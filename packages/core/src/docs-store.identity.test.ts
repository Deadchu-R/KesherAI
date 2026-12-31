import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { DocStore, docAtVersion, docStoreFor, docTools, findSection } from "./docs.js";

test("docs_store matches the ordered Rust fixture", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-02T00:00:00.000Z") });
  await mkdir(".kesher-tmp", { recursive: true });
  const root = await mkdtemp(join(".kesher-tmp", "docs-store-"));
  try {
    const dir = join(root, "docs");
    const pages = join(root, "pages");
    await mkdir(pages);
    const old = { title: "ישן", content: "# שלום", updatedAt: "2026-01-01T00:00:00.000Z" };
    for (const [name, data] of Object.entries({
      "p1.json": JSON.stringify(old), "bad.json": "{", "wrong.json": '{"content":42}',
      "עברית.json": JSON.stringify(old), "ignore.txt": JSON.stringify(old),
    })) await writeFile(join(pages, name), data);
    const store = docStoreFor(dir);
    const changes: Array<[string, number]> = [];
    for (const id of ["chat-c1", "chat-c2", "chat-other", "p1"]) {
      store.on(`change:${id}`, (rev: number) => changes.push([id, rev]));
    }
    const title = () => "סיכום";
    const [tool] = docTools(store, "c1", title);
    const [versionTool] = docTools(store, "c2", () => "Notes");
    const [otherTool] = docTools(store, "c3", title);
    const exports: unknown[] = [];
    const [exportTool] = docTools(store, "c1", title, {
      assets: {
        save: async (bytes, mime, options) => {
          exports.push({ text: Buffer.from(bytes).toString("utf8"), mime, options });
          return { id: "asset-1" } as Awaited<ReturnType<NonNullable<Parameters<typeof docTools>[3]>["assets"]["save"]>>;
        },
      },
    });
    const run = (input: Record<string, unknown>, selected = tool!) => selected.run(input, {} as never);
    const cases: unknown[] = [];
    const record = async (op: string, args: unknown[], fn: () => unknown) => {
      try {
        cases.push({ op, args, result: (await fn()) ?? null });
      } catch (e) {
        const { message, statusCode } = e as Error & { statusCode?: number };
        cases.push({ op, args, error: { message, statusCode } });
      }
    };
    for (const [body, heading] of [
      ["# A\nx\n## B\ny\n### C\nz\n## D\nw", "B"],
      ["# A\nx", "nope"], ["", ""], ["😀\n## שלום\r\nכן\n# סוף", "# שלום"],
      ["😀\n## שלום\nכן\n# סוף", "### שלום"], ["##  ", ""],
      ["#\uFEFFשלום\nגוף", " שלום "], ["#\u0085שלום\nגוף", "שלום"],
    ]) await record("findSection", [body, heading], () => findSection(body!, heading!));
    await record("docStoreFor", [], () => ({
      same: store === docStoreFor(dir), different: store !== docStoreFor(join(root, "other")),
      lexical: store !== docStoreFor(`${dir}/.`), store: store instanceof DocStore,
    }));
    await record("spec", [], () => ({ risk: tool!.risk, spec: tool!.spec }));
    await record("exportSpec", [], () => ({ risk: exportTool!.risk, spec: exportTool!.spec }));
    const toolCase = (input: Record<string, unknown>) => record("tool", [input], () => run(input));
    await toolCase({});
    await toolCase({ action: "write", title: "חוסמי בטא", body: "## מנגנון\r\nחוסמים β1.\n\n## תופעות\nעייפות." });
    await toolCase({ action: "section", heading: "מנגנון", body: "## מנגנון\nחוסמים קולטני β1 בלב." });
    await toolCase({ action: "append", body: "## מינונים\nלפי ההרצאה." });
    await record("get", ["chat-c1"], () => store.get("chat-c1"));
    for (const p of [{ body: "x", rev: 2 }, { body: 42, rev: 3 }, { body: "חדש", title: false, rev: 3 }]) {
      await record("save", ["chat-c1", p], () => store.save("chat-c1", p));
    }
    await toolCase({ action: "write", body: "" });
    await toolCase({ action: false, body: "text" });
    await toolCase({ action: "section", heading: 42, body: "# נוסף" });
    await toolCase({ action: "export" });
    for (const format of [42, " MD ", "pdf"]) {
      const input = { action: "export", format };
      await record("export", [input], () => run(input, exportTool));
    }
    await record("exports", [], () => exports.slice());
    await record("importPages", ["pages"], () => store.importPages(pages));
    await record("get", ["p1"], () => store.get("p1"));
    await record("importPages", ["pages"], () => store.importPages(pages));
    await record("importPages", ["none"], () => store.importPages(join(root, "none")));
    const other = { title: " שלי ", body: "א", convId: "other", source: { path: "sample.docx" } };
    await record("create", [other], () => store.create(other));
    await record("create", [other], () => store.create(other));
    const editOther = { action: "append", id: "chat-other", body: "ב" };
    await record("otherTool", [editOther], () => run(editOther, otherTool));
    await record("get", ["chat-other"], () => store.get("chat-other"));
    await record("get", ["chat-c3"], () => store.get("chat-c3"));
    const unknown = { action: "read", id: "nope" };
    await record("otherTool", [unknown], () => run(unknown, otherTool));
    await record("get", ["chat-c3"], () => store.get("chat-c3"));
    await record("get", ["missing"], () => store.get("missing"));
    for (const input of [{ action: "write", body: "one" }, { action: "append", body: "two" }]) {
      await record("versionTool", [input], () => run(input, versionTool));
    }
    await record("get", ["chat-c2"], () => store.get("chat-c2"));
    for (const [body, rev] of [["one\n\ntwo!", 2], ["one\n\ntwo!!", 3]] as const) {
      await record("save", ["chat-c2", { body, rev }], () => store.save("chat-c2", { body, rev }));
    }
    await record("restore", ["chat-c2", 1], () => store.restore("chat-c2", 1));
    await record("restore", ["chat-c2", 99], () => store.restore("chat-c2", 99));
    const versioned = (await store.get("chat-c2"))!;
    for (const ver of [2, 5, 99, "2"]) {
      await record("docAtVersion", ["chat-c2", ver], () => docAtVersion(versioned, ver as number));
    }
    await record("docAtVersion", ["p1", 1], async () => docAtVersion((await store.get("p1"))!, 1));
    await record("list", [], () => store.list());
    await record("save", ["missing", { body: "x", rev: 0 }], () => store.save("missing", { body: "x", rev: 0 }));
    const limit = 2 * 1024 * 1024 + 1;
    await record("saveSize", ["chat-c2", limit, 5], () => store.save("chat-c2", { body: "א".repeat(limit), rev: 5 }));
    await record("update", ["chat-c2", "edited"], () => store.update("chat-c2", (doc) => { doc.body = "edited"; }));
    const emptySection = { action: "section", heading: "missing", body: "א" };
    const [emptyTool] = docTools(store, "c4", () => "");
    await record("emptySectionTool", [emptySection], () => run(emptySection, emptyTool));
    await record("get", ["chat-c4"], () => store.get("chat-c4"));
    await record("remove", ["../p1"], () => store.remove("../p1"));
    await record("remove", ["p1"], () => store.remove("p1"));
    await record("get", ["p1"], () => store.get("p1"));
    await record("remove", ["p1"], () => store.remove("p1"));
    await record("changes", [], () => changes);
    if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("docs_store", cases);
    assert.deepEqual(readGolden("docs_store").map((value) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
