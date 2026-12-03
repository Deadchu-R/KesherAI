/**
 * Playwright check: a Hebrew sentence with an English code path or model name renders without the
 * punctuation reversing. The real `RichText` renderer produces the HTML, a Chromium-based browser lays
 * it out (Playwright's own Chromium when it is installed, otherwise the computer's Chrome or Edge) and
 * the test measures where each piece landed: the line's automatic direction, the isolated
 * left-to-right runs, the code spans, the full stop at the left end of the right-to-left line — in a
 * paragraph and inside table cells.
 *
 * Run: node --test --conditions=source --import tsx apps/web/src/bidi-render.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { createElement } from "react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RichText } from "./RichText.js";

// The test runner has no root tsconfig, so tsx compiles JSX with the classic transform, where JSX in
// the components resolves `React` from the global object; give it one before anything renders.
(globalThis as unknown as { React?: typeof React }).React ??= React;

/** Hebrew sentences with English inside: a code path, a model name with a percentage, backticked code. */
const SENTENCES = [
  "הרץ את src/app.ts ותראה תוצאה.",
  "המודל qwen-image-2512-Q4_K_M.gguf נטען תוך 85%.",
  "הרץ את `npm run build` ואז בדוק את C:\\Models\\dir.",
];

/** The same mixed text inside a table: a Hebrew cell with a path, and a model-name cell. */
const TABLE = [
  "| קובץ | מודל |",
  "| --- | --- |",
  "| הקובץ src/app.ts נפתח | qwen-image-2512-Q4_K_M.gguf |",
].join("\n");

/** One isolated run as the browser measured it: its text, direction, class and where it landed. */
interface RunShot {
  text: string;
  dir: string | null;
  cls: string;
  firstX: number;
  lastX: number;
  left: number;
}

/** A paragraph as the browser measured it: its direction, the full stop and the runs in it. */
interface LineShot {
  dir: string | null;
  paraLeft: number;
  stopText: string;
  stopLeft: number;
  runs: RunShot[];
  code: (string | null)[];
  html: string;
  kids: { tag: string; text: string; left: number; right: number }[];
}

/** A table cell: its direction and the isolated runs inside it. */
interface CellShot {
  dir: string | null;
  runs: RunShot[];
}

/** A browser to measure with: Playwright's Chromium when installed, else the system Chrome or Edge. */
async function openBrowser() {
  const require = createRequire(import.meta.url);
  let chromium: {
    executablePath: () => string;
    launch: (opts?: { channel?: string }) => Promise<{
      newPage: () => Promise<{
        setContent: (html: string) => Promise<void>;
        evaluate: <R>(fn: () => R) => Promise<R>;
      }>;
      close: () => Promise<void>;
    }>;
  };
  try {
    ({ chromium } = require("playwright"));
  } catch {
    return null;
  }
  try {
    if (existsSync(chromium.executablePath())) return await chromium.launch();
  } catch {
    /* no Playwright browser: fall through to the system's */
  }
  for (const channel of ["chrome", "edge"]) {
    try {
      return await chromium.launch({ channel });
    } catch {
      /* try the next browser */
    }
  }
  return null;
}

/** The page's markup: the real renderer's HTML for one piece of text, in the app's right-to-left page. */
function page(text: string): string {
  const html = renderToStaticMarkup(createElement(RichText, { text }));
  // tsx compiles with esbuild's keepNames, whose `__name` helper must exist inside the page too.
  return `<!doctype html><html dir="rtl"><head><meta charset="utf-8"><title>bidi</title><script>window.__name = function (f) { return f; };</script></head><body>${html}</body></html>`;
}

test("a Hebrew sentence with English code paths and model names renders without punctuation reversal", async (t) => {
  const browser = await openBrowser();
  if (!browser) return t.skip("no browser: Playwright's Chromium, Chrome or Edge is needed to measure");
  try {
    const pg = await browser.newPage();
    for (const text of SENTENCES) {
      await pg.setContent(page(text));
      const m = await pg.evaluate<LineShot>(() => {
        const box = (node: Node, from: number, to: number) => {
          const r = document.createRange();
          r.setStart(node, from);
          r.setEnd(node, to);
          return r.getBoundingClientRect();
        };
        const runsIn = (root: Element): RunShot[] =>
          [...root.querySelectorAll("bdi")].map((b) => {
            const node = b.firstChild ?? b;
            const own = b.textContent ?? "";
            const a = box(node, 0, 1);
            const z = box(node, Math.max(own.length - 1, 1), own.length);
            return {
              text: own,
              dir: b.getAttribute("dir"),
              cls: b.className,
              firstX: a.left,
              lastX: z.left,
              left: b.getBoundingClientRect().left,
            };
          });
        const p = document.querySelector("p");
        if (!p) return { dir: null, paraLeft: 0, stopText: "", stopLeft: 0, runs: [], code: [], html: "", kids: [] };
        const para = p.getBoundingClientRect();
        let last: Node = p;
        while (last.lastChild) last = last.lastChild;
        const own = last.textContent ?? "";
        const stop = box(last, Math.max(own.length - 1, 0), own.length);
        return {
          dir: p.getAttribute("dir"),
          paraLeft: para.left,
          stopText: own.slice(-1),
          stopLeft: stop.left,
          runs: runsIn(p),
          code: [...p.querySelectorAll("code")].map((c) => c.getAttribute("dir")),
          html: p.innerHTML,
          kids: [...p.childNodes].map((n) => {
            const r =
              n.nodeType === 3
                ? box(n, 0, Math.max((n.textContent ?? "").length, 1))
                : (n as Element).getBoundingClientRect();
            return { tag: n.nodeName, text: (n.textContent ?? "").slice(0, 40), left: r.left, right: r.right };
          }),
        };
      });
      assert.equal(m.dir, "rtl", `the line "${text}" is placed right to left automatically`);
      assert.equal(m.stopText, ".", `the line "${text}" ends with a full stop`);
      assert.ok(
        m.stopLeft - m.paraLeft < 4,
        `the full stop of "${text}" sits at the left end of the right-to-left line (stop ${m.stopLeft}, line ${m.paraLeft}) html=${m.html} kids=${JSON.stringify(m.kids)}`,
      );
      assert.ok(m.runs.length >= 1, `the English run of "${text}" is isolated in a <bdi>`);
      for (const run of m.runs) {
        assert.equal(run.dir, "ltr", `the run "${run.text}" is marked left to right`);
        assert.ok(run.cls.includes("bidi-iso"), `the run "${run.text}" carries the isolation class`);
        if (run.text.length > 1) {
          assert.ok(run.lastX > run.firstX, `the run "${run.text}" reads left to right on screen, not reversed`);
        }
        assert.ok(
          m.stopLeft + 4 < run.left,
          `the full stop stays left of "${run.text}" instead of jumping beside it`,
        );
      }
      for (const dir of m.code) assert.equal(dir, "ltr", `a code span of "${text}" stays left to right`);
    }

    await pg.setContent(page(TABLE));
    const cells = await pg.evaluate<CellShot[]>(() => {
      const box = (node: Node, from: number, to: number) => {
        const r = document.createRange();
        r.setStart(node, from);
        r.setEnd(node, to);
        return r.getBoundingClientRect();
      };
      return [...document.querySelectorAll("th, td")].map((c) => ({
        dir: c.getAttribute("dir"),
        runs: [...c.querySelectorAll("bdi")].map((b) => {
          const node = b.firstChild ?? b;
          const own = b.textContent ?? "";
          const a = box(node, 0, 1);
          const z = box(node, Math.max(own.length - 1, 1), own.length);
          return {
            text: own,
            dir: b.getAttribute("dir"),
            cls: b.className,
            firstX: a.left,
            lastX: z.left,
            left: b.getBoundingClientRect().left,
          };
        }),
      }));
    });
    assert.equal(cells.length, 4, "the table renders its two header cells and its two body cells");
    assert.equal(cells[0]!.dir, "rtl", "the Hebrew header cell is right to left");
    assert.equal(cells[1]!.dir, "rtl", "the Hebrew header cell is right to left");
    const pathCell = cells[2]!;
    assert.equal(pathCell.dir, "rtl", "a Hebrew cell with a path is right to left");
    const pathRun = pathCell.runs[0];
    assert.ok(pathRun, "the path inside the Hebrew cell is isolated in a <bdi>");
    assert.equal(pathRun.dir, "ltr", "the path in the cell is marked left to right");
    assert.ok(pathRun.lastX > pathRun.firstX, "the path in the cell reads left to right on screen");
    assert.equal(cells[3]!.dir, "ltr", "a model-name cell is placed left to right automatically");
  } finally {
    await browser.close();
  }
});