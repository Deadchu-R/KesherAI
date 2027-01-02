import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { checkToolsTool, htmlToText, installCommand, parseSearchResults, webFetchTool } from "./system-tools.js";

test("install commands per platform", () => {
  assert.match(installCommand("python", "win32") ?? "", /^winget install --id Python\.Python\.3\.12 -e/);
  assert.equal(installCommand("java", "darwin"), "brew install openjdk@21");
  assert.equal(installCommand("git", "linux"), "sudo apt-get install -y git");
  assert.equal(installCommand("nope", "win32"), undefined);
});

test("check_tools uses programs from outside the project only", async () => {
  const base = await mkdtemp(join(tmpdir(), "kesher-tools-"));
  const project = join(base, "project");
  const outside = join(base, "outside");
  const program = async (dir: string, name: string, says: string) => {
    await mkdir(dir, { recursive: true });
    const file = join(dir, process.platform === "win32" ? `${name}.cmd` : name);
    await writeFile(file, process.platform === "win32" ? `@echo ${says}\r\n` : `#!/bin/sh\necho ${says}\n`);
    await chmod(file, 0o755);
  };
  const before = process.env.PATH;
  try {
    // In the project's root, in a folder of it that is on the PATH, and in one reached by a relative entry.
    await program(project, "cmake", "from-project");
    await program(join(project, "bin"), "gh", "from-project");
    await program(join(project, "rel"), "ffmpeg", "from-project");
    await program(outside, "cmake", "from-outside");
    await program(outside, "gh", "from-outside");
    await program(outside, "ffmpeg", "from-outside");
    process.env.PATH = [".", "rel", join(project, "bin"), outside, before].join(delimiter);
    const r = await checkToolsTool.run({ names: ["cmake", "github", "ffmpeg"] }, { workspace: project, signal: new AbortController().signal, recordChange() {} });
    assert.equal(r.output, "cmake: from-outside\ngithub: from-outside\nffmpeg: from-outside\n\nTo install one, call install_tool.");
  } finally {
    process.env.PATH = before;
    await rm(base, { recursive: true, force: true });
  }
});

test("search results and page text", () => {
  const html = '<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fdocs.python.org%2F3%2F&amp;rut=x">Python <b>docs</b></a><a class="result__snippet" href="x">The official <b>Python</b> documentation.</a>';
  assert.deepEqual(parseSearchResults(html), [{ title: "Python docs", url: "https://docs.python.org/3/", snippet: "The official Python documentation." }]);
  assert.equal(htmlToText("<html><script>x()</script><h1>Title</h1><p>Hello &amp; welcome</p></html>"), "Title\n Hello & welcome");
  // Numbered entities (DuckDuckGo's titles), and "&amp;lt;" stays the text "&lt;".
  assert.equal(htmlToText("Carlsen&#x27;s style &#8212; a &amp;lt;b&amp;gt; tag"), "Carlsen's style — a &lt;b&gt; tag");
});

test("web_fetch refuses this computer and the home network", async () => {
  const ctx = { signal: new AbortController().signal, recordChange() {} };
  for (const url of ["http://localhost:7420/api/remote", "http://127.0.0.1:7420", "http://192.168.1.1", "file:///etc/passwd"]) {
    await assert.rejects(webFetchTool.run({ url }, ctx), /public web pages|http and https/, url);
  }
});

test("web_fetch: a page that does not open directly is tried once through Tor, and says so", async () => {
  let asked = "";
  const r = await webFetchTool.run({ url: "https://blocked.invalid/news" }, {
    signal: new AbortController().signal,
    recordChange: () => undefined,
    viaTor: async (url) => {
      asked = url;
      return { url, status: 200, type: "text/html", body: "<p>the article</p>" };
    },
  });
  assert.equal(asked, "https://blocked.invalid/news");
  assert.match(r.output, /Opened through Tor[\s\S]*the article/);
  await assert.rejects(webFetchTool.run({ url: "https://blocked.invalid/x" }, { signal: new AbortController().signal, recordChange: () => undefined }), /did not open/);
});

test("web_fetch: .onion only when allowed in Settings, and only through Tor", async () => {
  const ctx = { signal: new AbortController().signal, recordChange: () => undefined };
  await assert.rejects(webFetchTool.run({ url: "http://abcdefghijklmnop.onion/" }, ctx), /Settings → Web/);
  await assert.rejects(webFetchTool.run({ url: "http://abcdefghijklmnop.onion/" }, { ...ctx, web: { onion: true } }), /install Tor/);
  const r = await webFetchTool.run({ url: "http://abcdefghijklmnop.onion/" }, { ...ctx, web: { onion: true }, viaTor: async (url) => ({ url, status: 200, type: "text/html", body: "<p>hidden</p>" }) });
  assert.match(r.output, /\.onion site, opened through Tor[\s\S]*hidden/);
});

test("web_search: a long sentence or a command to create something is not a query", async () => {
  const { isSearchQuery, SHORT_QUERY_MESSAGE, webSearchTool } = await import("./system-tools.js");
  assert.equal(isSearchQuery("hollow knight soundtrack composer"), true);
  assert.equal(isSearchQuery("מזג אוויר בחיפה מחר"), true);
  assert.equal(isSearchQuery("תיצור לי שיר על האביב"), false);
  assert.equal(isSearchQuery("תצייר לי תמונה של חתול"), false);
  assert.equal(isSearchQuery("create a picture of a cat"), false);
  assert.equal(isSearchQuery("Make me a song about Hollow Knight"), false);
  assert.equal(isSearchQuery("one two three four five six seven eight nine ten eleven twelve"), true);
  assert.equal(isSearchQuery("one two three four five six seven eight nine ten eleven twelve thirteen"), false);
  await assert.rejects(webSearchTool.run({ query: "תיצור לי תמונה של הר בשקיעה עם אגם" }, {} as never), new RegExp(SHORT_QUERY_MESSAGE.slice(0, 30)));
});
