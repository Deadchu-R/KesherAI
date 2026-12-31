import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { documentText, formatPages } from "@kesher/agent";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { docToDocx } from "./doc-export.js";
import { gmailText, googleTools, rawEmail } from "./google-tools.js";
import type { GoogleDrive } from "./google.js";

process.env.TZ = "UTC";
const b64 = (s: string) => Buffer.from(s).toString("base64url");
const headers = (o: Record<string, string>) => Object.entries(o).map(([name, value]) => ({ name, value }));

const PARTS: unknown[] = [
  null, {}, { mimeType: "text/plain", body: { data: b64("שלום\nworld") } },
  { parts: [{ mimeType: "text/html", body: { data: b64("<STYLE>a{}\n</style><p>א&nbsp;&amp;lt;</p>\n\n\n<br />x<script>\n1</script> ") } }] },
  { parts: [{ parts: [{ mimeType: "text/plain", body: { data: b64("deep") } }] }] },
  { body: { data: b64("<b>bare</b> &gt;") } },
];
const MAILS = [
  { to: "a@b.test", subject: "Hi", body: "" }, { to: "א@ב.test", subject: "נושא", body: "ש".repeat(100), cc: "c@d.test" },
  { to: "a", subject: "s", body: "x".repeat(57), inReplyTo: "<1@x>" }, { to: "", subject: "", body: "y".repeat(120), cc: "" },
];

const message = { id: "m1", threadId: "t1", snippet: "snip", labelIds: ["UNREAD"], payload: { headers: headers({ from: "F", To: "T", Subject: "S", Date: "D", "Message-ID": "<m@x>" }), parts: [{ filename: "a.pdf" }, { mimeType: "text/plain", body: { data: b64("body") } }] } };
const EVENTS = { items: [{ start: { dateTime: "s" }, end: { date: "e" } }, { summary: "פגישה", location: "L", attendees: [{ email: "a@b" }, { email: "c@d" }], hangoutLink: "H" }] };
const FILES = { files: [{ id: "f", name: "n", mimeType: "m", modifiedTime: "t", webViewLink: "l", owners: [{ displayName: "O" }] }, { id: "g", name: "h", mimeType: "k" }] };
const meta = (mimeType: string, size?: string, name = "File.PDF") => ({ name, mimeType, webViewLink: "L", ...(size ? { size } : {}) });

/** Tool, input, the answers of the API in order, the bytes of a raw call, upload errors. */
const STEPS: Array<[string, Record<string, unknown>, unknown[], string?, string[]?]> = [
  ["gmail_search", { query: " from:א a'b ", max: "3" }, [{ messages: [{ id: "m1" }] }, message]],
  ["gmail_search", { query: 5, max: 99 }, [{}]],
  ["gmail_search", { query: "q", max: -2 }, [{ messages: [] }]],
  ["gmail_read", { id: "a/b" }, [message]],
  ["gmail_draft", { to: " x@y ", subject: "ש", body: "b", cc: "c@d", reply_to: "m 1" }, [message, { id: "d1" }]],
  ["gmail_draft", { to: "x", subject: "s", body: "b", cc: 4 }, [{ id: "d2" }]],
  ["calendar_events", {}, [EVENTS]],
  ["calendar_events", { from: "2026-11-09", to: "2026-11-09T14:00", query: "a b&ג*~" }, [{}]],
  ["calendar_events", { from: "2026-11-09T14:00:00+02:00" }, [{ items: [] }]],
  ["calendar_events", { from: "soon" }, []],
  ["calendar_add_event", { title: " T ", start: "s", end: "e", description: "d", location: "l", guests: ["a@b", 3, null] }, [{ htmlLink: "H" }]],
  ["calendar_add_event", { title: "T", start: "s", end: "e", guests: [] }, [{}]],
  ["drive_search", { query: "a'\\b", type: "DOC", max: 2.5 }, [FILES]],
  ["drive_search", { query: "q", type: "zip" }, [{}]],
  ["drive_read", { id: "x y" }, [meta("application/vnd.google-apps.folder"), FILES]],
  ["drive_read", { id: "x" }, [meta("application/vnd.google-apps.folder"), {}]],
  ["drive_read", { id: "x" }, [meta("application/vnd.google-apps.spreadsheet")], "\ufeffa,b"],
  ["drive_read", { id: "x" }, [meta("text/markdown", "10")], "א".repeat(40_001)],
  ["drive_read", { id: "x" }, [meta("application/json", "6000000")]],
  ["drive_read", { id: "x" }, [meta("application/pdf", "100000001")]],
  ["drive_read", { id: "x" }, [meta("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "9", "Report.DocX")], "docx"],
  ["drive_read", { id: "x" }, [meta("image/png")]],
  ["drive_create_doc", { title: "  ", content: "# א" }, [{ id: "n" }]],
  ["drive_create_doc", { title: "T \"q\"", content: "c" }, [{ id: "n", webViewLink: "W" }]],
  ["drive_upload_file", { path: " /a/b.apk " }, []],
  ["drive_upload_file", { path: "p", folder: "F".repeat(101) }, [], undefined, ["upload failed (403)"]],
  ["drive_upload_file", { path: "p" }, [], undefined, ["broke 4040"]],
  ["drive_upload_file", {}, []],
];

test("google_tools identity", async () => {
  const cases: unknown[] = [];
  for (const part of PARTS) cases.push({ op: "text", part, expected: gmailText((part ?? undefined) as never) });
  for (const mail of MAILS) cases.push({ op: "mail", mail, expected: rawEmail(mail) });
  for (const [has, connected] of [[["gmail", "calendar", "drive"], true], [["calendar"], false], [[], true]] as const) {
    const g = { has: (s: string) => (has as readonly string[]).includes(s), connected, base: () => "B" } as unknown as GoogleDrive;
    cases.push({ op: "tools", has, connected, expected: googleTools(g).map(({ risk, spec }) => ({ risk, spec })) });
  }
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const realNow = Date.now;
  const RealDate = Date;
  const NOW = 1_800_000_000_000;
  globalThis.Date = class extends RealDate {
    constructor(...a: unknown[]) {
      super(...((a.length ? a : [NOW]) as [number]));
    }
    static now() { return NOW; }
  } as DateConstructor;
  try {
    for (const [name, input, answers, raw, fails = []] of STEPS) {
      const calls: unknown[] = [];
      const left = [...answers];
      const errors = [...fails];
      const bytes = raw === "docx" ? docToDocx("t", "שלום") : new TextEncoder().encode(raw ?? "");
      let pages: unknown = null;
      if (raw === "docx") {
        const doc = await documentText(bytes, "Report.docx");
        const f = formatPages(doc, 1, doc.pages.length, 40_000);
        pages = { text: f.text, last: f.last, total: doc.pages.length, pdf: doc.kind === "pdf" };
      }
      const g = {
        has: () => true,
        connected: true,
        base: (s: string) => `https://${s}.test`,
        uploadBase: () => "https://up.test",
        api: async (url: string, o?: { headers: Record<string, string>; body: string }) => {
          calls.push(["api", url, ...(o ? [o.headers["content-type"], o.body] : [])]);
          return left.shift();
        },
        raw: async (url: string) => {
          calls.push(["raw", url]);
          return new Response(bytes);
        },
        ensureFolder: async (folder: string, fresh?: boolean) => {
          calls.push(["folder", folder, Boolean(fresh)]);
          return fresh ? "new" : "old";
        },
        uploadFile: async (path: string, folder: string, progress: (a: number, b: number) => void) => {
          calls.push(["upload", path, folder]);
          const error = errors.shift();
          if (error) throw new Error(error);
          for (const sent of [1, 2_000_000, 2_100_000, 20_971_520]) progress(sent, 20_971_520);
          return { size: 20_971_520, link: "LINK" };
        },
      } as unknown as GoogleDrive;
      const tool = googleTools(g).find((t) => t.spec.name === name)!;
      const preview = tool.preview ? await tool.preview(input, {} as never) : null;
      let expected: unknown;
      try {
        const progress: string[] = [];
        const out = await tool.run(input, { progress: (s: string) => progress.push(s) } as never);
        expected = { ok: out.output, progress, calls };
      } catch (err) {
        expected = { error: (err as Error).message, progress: [], calls };
      }
      cases.push({ op: "run", name, input, answers, raw: Buffer.from(bytes).toString("base64"), fails, pages, now: NOW, zone, preview, expected });
    }
  } finally {
    globalThis.Date = RealDate;
    Date.now = realNow;
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    const fixture = new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/google_tools.jsonl", import.meta.url);
    assert.ok(!existsSync(fixture), "the identity fixture already exists");
    writeGolden("google_tools", cases);
  }
  assert.deepEqual(readGolden("google_tools").map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
