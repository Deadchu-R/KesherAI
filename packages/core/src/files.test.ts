import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { createKesherServer } from "./server.js";
import { pageRenderSize } from "./pdf-pages.js";

test("a chat gets its own files folder that can be listed and downloaded", async () => {
  const s = await createKesherServer({ dataDir: await mkdtemp(join(tmpdir(), "kesher-files-")), autodetect: false, pluginRoots: [] });
  try {
    const c = (await s.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat", modelId: "x/y" } })).json() as { id: string };
    await s.services.conversations.open(c.id);
    const { folder } = (await s.app.inject({ method: "GET", url: `/api/conversations/${c.id}/files` })).json() as { folder: string };
    await writeFile(join(folder, "hello.txt"), "hello world");
    const list = (await s.app.inject({ method: "GET", url: `/api/conversations/${c.id}/files` })).json() as { files: Array<{ name: string; size: number }> };
    assert.equal(list.files[0]?.name, "hello.txt");
    assert.equal(list.files[0]?.size, 11);
    const dl = await s.app.inject({ method: "GET", url: `/api/conversations/${c.id}/files/download?path=${encodeURIComponent("hello.txt")}` });
    assert.equal(dl.body, "hello world");
    const zip = await s.app.inject({ method: "GET", url: `/api/conversations/${c.id}/files/zip` });
    assert.equal(zip.headers["content-type"], "application/zip");
    const entries = Object.keys(unzipSync(new Uint8Array(Buffer.from(zip.body, "latin1"))));
    assert.ok(entries.includes("hello.txt"), entries.join(","));
    const evil = (await s.app.inject({ method: "GET", url: `/api/conversations/${c.id}/files/download?path=${encodeURIComponent("../escape.txt")}` })).json() as { path: string };
    assert.ok(evil.path.includes(join("shared", "folder", "escape.txt")), evil.path);
    const tree = (await s.app.inject({ method: "GET", url: `/api/conversations/${c.id}/files/preview?path=${encodeURIComponent("shared/Game")}` })).json() as { kind: string; text: string };
    assert.equal(tree.kind, "text");
    assert.match(tree.text, /src\/\n {2}main\.ts \(1 B\)/);
  } finally {
    await s.close();
  }
});

test("a PDF card's page route falls back quietly when the page cannot be drawn", async () => {
  const s = await createKesherServer({ dataDir: await mkdtemp(join(tmpdir(), "kesher-files-")), autodetect: false, pluginRoots: [] });
  try {
    const c = (await s.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat", modelId: "x/y" } })).json() as { id: string };
    await s.services.conversations.open(c.id);
    const { folder } = (await s.app.inject({ method: "GET", url: `/api/conversations/${c.id}/files` })).json() as { folder: string };
    await writeFile(join(folder, "report.pdf"), Buffer.from("%PDF-1.4 fake"));
    const r = await s.app.inject({ method: "GET", url: `/api/conversations/${c.id}/files/page?path=${encodeURIComponent("report.pdf")}` });
    assert.equal(r.statusCode, 404, "no page image off Windows or when Windows cannot open it: the card keeps its icon");
    assert.equal(pageRenderSize(612, 792, 720)?.width, 720);
  } finally {
    await s.close();
  }
});
