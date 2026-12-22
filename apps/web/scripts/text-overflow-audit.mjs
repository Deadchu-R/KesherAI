#!/usr/bin/env node
/* global process */
/**
 * Text-overflow audit: opens every KesherAI page at 390 px and 1280 px (RTL Hebrew),
 * injects long-string fixtures, and reports elements whose text escapes their box.
 *
 * Usage: node scripts/text-overflow-audit.mjs [base-url]
 *   base-url defaults to http://localhost:5173 (Vite dev server).
 *
 * Exit code 0 = no overflow found; non-zero = issues printed to stderr.
 */

import { chromium } from "playwright";

const BASE = process.argv[2] || "http://localhost:5173";
const VIEWPORTS = [390, 1280];

/** Pages derived from APP_PAGES in page-surface.ts (hash routes). */
const PAGES = [
 "",
 "usage", "health", "logs", "research", "updates", "downloads",
 "task-inbox", "runs", "tasks", "self-work", "scheduled", "archived", "chat-reports", "day",
 "models", "parts", "connections", "plugins", "settings", "remote",
 "games", "stremio", "unreal", "unity", "godot", "training", "community", "apps", "watch", "inbox",
 "memory", "knowledge", "libraries", "personas", "prompts",
 "browser", "travel", "translate", "compare", "pipelines", "nodes", "batch", "bank",
 "claude-import", "lens", "ideas", "design",
].map((p) => (p ? `#/${p}` : ""));

const FIXTURES = [
 "פנימייההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההההה......",
 "https://kesher.ai/very/long/path/that/should/wrap/or/truncate/instead/of/breaking/the/layout/at/any/viewport/width/including/390px/and/1280px/with/query=params&and=more&stuff=here",
 "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee-ffffffff-gggg-hhhh-iiii-jjjj-kkkkkkkkkkkk",
 "בדיקה ארוכה מאוד עם טקסט בעברית and English mixed together כדי לוודא שהטקסט לא בורח מהקופסה בשום מצב",
];

/**
 * Inject fixtures into visible text nodes and inputs, then collect overflow issues.
 * Runs inside the browser page context via page.evaluate.
 */
const AUDIT_SCRIPT = (fixtures) => {
 const SKIP = "script, style, noscript, svg, canvas, video, audio, iframe, [aria-hidden='true'], .visually-hidden, .sr-only";

 function uniqueSelector(el) {
 if (el.id) return `#${el.id}`;
 const parts = [];
 let cur = el;
 while (cur && cur !== document.body) {
 let seg = cur.tagName.toLowerCase();
 if (cur.id) { parts.unshift(`#${cur.id}`); break; }
 if (cur.className && typeof cur.className === "string") {
 const cls = cur.className.trim().split(/\s+/).filter((c) => c && !c.startsWith("__")).slice(0, 2).join(".");
 if (cls) seg += `.${cls}`;
 }
 parts.unshift(seg);
 cur = cur.parentElement;
 }
 return parts.join(" > ") || el.tagName.toLowerCase();
 }

 function isScrollable(el) {
 const s = getComputedStyle(el);
 return s.overflowX === "auto" || s.overflowX === "scroll" || s.overflowY === "auto" || s.overflowY === "scroll";
 }

 // Save originals
 const originals = new Map();
 const inputs = new Map();
 const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
 let node;
 while ((node = walker.nextNode())) {
 if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) originals.set(node, node.textContent);
 else if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) inputs.set(node, node.value);
 }

 // Inject fixtures
 let idx = 0;
 for (const [textNode] of originals) { textNode.textContent = fixtures[idx % fixtures.length]; idx++; }
 for (const [input] of inputs) { input.value = fixtures[idx % fixtures.length]; idx++; }
 void document.body.offsetHeight;

 // Collect issues
 const issues = [];
 const docEl = document.documentElement;
 if (docEl.scrollWidth > docEl.clientWidth + 1) {
 issues.push({ selector: "<html>", reason: "pageScroll", detail: `scrollWidth ${docEl.scrollWidth} > clientWidth ${docEl.clientWidth}` });
 }
 for (const el of document.querySelectorAll("*")) {
 if (!(el instanceof HTMLElement)) continue;
 if (el.matches(SKIP)) continue;
 if (!el.offsetParent && el !== document.body) continue;
 if (isScrollable(el)) continue;
 const rect = el.getBoundingClientRect();
 if (rect.width < 1 || rect.height < 1) continue;
 if (el.scrollWidth > el.clientWidth + 1) {
 issues.push({ selector: uniqueSelector(el), reason: "scrollWidth", detail: `scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth}` });
 }
 const parent = el.parentElement;
 if (parent && parent !== document.body) {
 const pRect = parent.getBoundingClientRect();
 if (rect.right > pRect.right + 2 || rect.left < pRect.left - 2) {
 issues.push({ selector: uniqueSelector(el), reason: "bounds", detail: `[${Math.round(rect.left)},${Math.round(rect.right)}] outside parent [${Math.round(pRect.left)},${Math.round(pRect.right)}]` });
 }
 }
 }

 // Restore
 for (const [textNode, orig] of originals) textNode.textContent = orig;
 for (const [input, orig] of inputs) input.value = orig;
 void document.body.offsetHeight;

 return issues;
};

async function main() {
 const browser = await chromium.launch({ headless: true });
 const context = await browser.newContext({ locale: "he-IL", dir: "rtl" });
 const allIssues = [];

 for (const vp of VIEWPORTS) {
 await context.setViewportSize({ width: vp, height: 844 });
 for (const hash of PAGES) {
 const url = `${BASE}/${hash}`;
 const page = await context.newPage();
 try {
 await page.goto(url, { waitUntil: "networkidle", timeout: 15000 }).catch(() => {});
 await page.waitForTimeout(500);
 const issues = await page.evaluate(AUDIT_SCRIPT, FIXTURES);
 for (const issue of issues) {
 allIssues.push({ viewport: vp, page: hash || "/", ...issue });
 }
 } catch (err) {
 console.error(`ERROR loading ${url}: ${err.message}`);
 } finally {
 await page.close();
 }
 }
 }

 await browser.close();

 if (allIssues.length === 0) {
 console.log("✅ No text overflow found at 390 px or 1280 px.");
 process.exit(0);
 } else {
 console.error(`❌ Found ${allIssues.length} text-overflow issue(s):\n`);
 for (const i of allIssues) {
 console.error(`  [${i.viewport}px] ${i.page} → ${i.selector} (${i.reason}): ${i.detail}`);
 }
 process.exit(1);
 }
}

main().catch((err) => { console.error(err); process.exit(2); });