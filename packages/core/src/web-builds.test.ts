import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canSymlink, NO_SYMLINK } from "./test-utils.js";
import {
  WebBuilds, buildHeaders, detectThreads, godotWebExportArgs, godotWebPreset, isolationNotes, parseRange, playerPage, resolveBuildFile, typeOf, unityWebBuildArgs,
} from "./web-builds.js";

async function project() {
  const proj = await mkdtemp(join(tmpdir(), "kesher-web-"));
  const out = join(proj, "Builds", "Web");
  await mkdir(join(out, "Build"), { recursive: true });
  await writeFile(join(out, "index.html"), "<html></html>");
  await writeFile(join(out, "Build", "g.wasm.br"), "wasm");
  const outside = await mkdtemp(join(tmpdir(), "kesher-web-out-"));
  await writeFile(join(outside, "secret.txt"), "secret");
  return { proj, out, outside };
}

test("MIME types and encodings for a Unity/Godot build", () => {
  assert.deepEqual(typeOf("Build/g.wasm"), { type: "application/wasm" });
  assert.deepEqual(typeOf("Build/g.wasm.br"), { type: "application/wasm", encoding: "br" });
  assert.deepEqual(typeOf("Build/g.data.gz"), { type: "application/octet-stream", encoding: "gzip" });
  assert.deepEqual(typeOf("Build/g.framework.js.br"), { type: "text/javascript; charset=utf-8", encoding: "br" });
  assert.equal(typeOf("index.js").type, "text/javascript; charset=utf-8");
  assert.equal(typeOf("game.pck").type, "application/octet-stream");
  // Unity's decompression fallback: sent as it is.
  assert.deepEqual(typeOf("Build/g.data.unityweb"), { type: "application/octet-stream" });
});

test("COOP/COEP only for a build with threads", () => {
  assert.equal(buildHeaders(false)["cross-origin-opener-policy"], undefined);
  assert.equal(buildHeaders(true)["cross-origin-opener-policy"], "same-origin");
  assert.equal(buildHeaders(true)["cross-origin-embedder-policy"], "require-corp");
});

test("ranges: one range, open end, suffix, and what cannot be met", () => {
  assert.deepEqual(parseRange("bytes=0-99", 1000), { start: 0, end: 99 });
  assert.deepEqual(parseRange("bytes=900-", 1000), { start: 900, end: 999 });
  assert.deepEqual(parseRange("bytes=-100", 1000), { start: 900, end: 999 });
  assert.deepEqual(parseRange("bytes=0-5000", 1000), { start: 0, end: 999 });
  assert.equal(parseRange("bytes=1000-", 1000), "invalid");
  assert.equal(parseRange("bytes=0-1,5-6", 1000), undefined);
  assert.equal(parseRange(undefined, 1000), undefined);
});

test("a build folder must be inside the project and have an index.html", { skip: !(await canSymlink()) && NO_SYMLINK }, async () => {
  const { proj, out, outside } = await project();
  const b = new WebBuilds();
  const one = await b.register(proj, "Builds/Web");
  assert.equal(one.threads, false);
  assert.equal((await b.register(proj, out)).id, one.id, "the same folder keeps its address");
  await assert.rejects(b.register(proj, ".."), /inside the project/);
  await assert.rejects(b.register(proj, outside), /inside the project/);
  await assert.rejects(b.register(proj, "Builds/None"), /does not exist/);
  await assert.rejects(b.register(proj, "Builds"), /index\.html/);
  // A symlink inside the project that points out is refused too.
  await symlink(outside, join(proj, "link"), "dir");
  await assert.rejects(b.register(proj, "link"), /inside the project|index\.html/);
  assert.equal(b.get("not-an-id"), undefined);
});

test("files: no ../, no symlinks out, a folder gives its index.html, never a listing", { skip: !(await canSymlink()) && NO_SYMLINK }, async () => {
  const { out, outside } = await project();
  await symlink(outside, join(out, "escape"), "dir");
  await symlink(join(outside, "secret.txt"), join(out, "s.txt"));
  assert.ok(await resolveBuildFile(out, "Build/g.wasm.br"));
  assert.ok((await resolveBuildFile(out, ""))?.file.endsWith("index.html"));
  assert.equal(await resolveBuildFile(out, "../secret.txt"), undefined);
  assert.equal(await resolveBuildFile(out, "Build/../../x"), undefined);
  assert.equal(await resolveBuildFile(out, "escape/secret.txt"), undefined);
  assert.equal(await resolveBuildFile(out, "s.txt"), undefined);
  assert.equal(await resolveBuildFile(out, "Build"), undefined, "a folder without index.html is not listed");
  assert.equal(await resolveBuildFile(out, "a\\b"), undefined);
  assert.equal(await resolveBuildFile(out, "a\0b"), undefined);
});

test("threads are detected from Godot's page and Emscripten workers", async () => {
  const { out } = await project();
  assert.equal(await detectThreads(out), false);
  await writeFile(join(out, "index.html"), "const GODOT_THREADS_ENABLED = true;");
  assert.equal(await detectThreads(out), true);
  await writeFile(join(out, "index.html"), "const GODOT_THREADS_ENABLED = false;");
  await writeFile(join(out, "Build", "g.worker.js"), "");
  assert.equal(await detectThreads(out), true);
});

test("the command builders", () => {
  assert.deepEqual(unityWebBuildArgs("/p", "/p/Builds/Web").slice(0, 6), ["build", "/p", "--target", "WebGL", "--output-path", "/p/Builds/Web"]);
  const g = godotWebExportArgs("/p", "/p/Builds/Web");
  assert.deepEqual(g.slice(0, 5), ["--headless", "--path", "/p", "--export-release", "Web"]);
  assert.ok(g[5]?.endsWith("index.html"));
  const cfg = '[preset.0]\n\nname="Windows"\nplatform="Windows Desktop"\n\n[preset.1]\n\nname="Web build"\nplatform="Web"\n';
  assert.equal(godotWebPreset(cfg), "Web build");
  assert.equal(godotWebPreset('[preset.0]\nname="Windows"\nplatform="Windows Desktop"\n'), undefined);
  assert.equal(godotWebPreset(""), undefined);
});

test("the player page has back and reload in both languages", () => {
  const he = playerPage("a".repeat(32), "he");
  assert.match(he, /dir="rtl"/);
  assert.match(he, /חזרה/);
  assert.match(playerPage("a".repeat(32), "en"), /Reload/);
  assert.match(he, /src="\/a{32}\/"/);
});

test("a threaded build's player page checks crossOriginIsolated and explains why not, in both languages", () => {
  const off = playerPage("a".repeat(32), "en");
  assert.match(off, /if \(false && !self\.crossOriginIsolated\)/, "a build without threads never shows the note");
  const en = playerPage("a".repeat(32), "en", true);
  assert.match(en, /if \(true && !self\.crossOriginIsolated\)/);
  assert.ok(en.includes(JSON.stringify(isolationNotes("en").insecure)));
  assert.ok(en.includes(JSON.stringify(isolationNotes("en").headers)));
  const he = playerPage("a".repeat(32), "he", true);
  assert.ok(he.includes(JSON.stringify(isolationNotes("he").insecure)));
  assert.match(isolationNotes("he").insecure, /https/);
  assert.match(isolationNotes("en").headers, /COOP\/COEP/);
  assert.doesNotMatch(en, /<\/script>[\s\S]*<\/script>/, "the notes do not close the script early");
});
