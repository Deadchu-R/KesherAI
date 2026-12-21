// Run against a disposable local KesherAI instance with an empty data directory:
// node --import tsx apps/web/scripts/audit-overflow.mjs 7991
import { readFileSync } from "node:fs";
import process from "node:process";
import { chromium } from "playwright";
import { fixtures, violations, visits, widths } from "./overflow.ts";

const origin = new URL("http://127.0.0.1:" + Number(process.argv[2] ?? 7991)).origin;
const screens = visits(readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8"));
const problems = new Set();
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });

// Measure synchronously and restore the original text nodes before React can update.
function measure(sample) {
  const saved = new Map();
  const scrolls = style => /^(auto|scroll)$/.test(style.overflowX);
  const selector = el => {
    const parts = [];
    for (; el.parentElement && !el.id; el = el.parentElement) {
      const index = Array.from(el.parentElement.children).indexOf(el) + 1;
      parts.unshift(el.localName + ":nth-child(" + index + ")");
    }
    parts.unshift(el.id ? "#" + CSS.escape(el.id) : el.localName);
    return parts.join(" > ");
  };
  try {
    if (sample) {
      const scope = document.querySelector(".page-panel-body") ?? document.querySelector("main") ?? document.body;
      for (const el of scope.querySelectorAll("h1,h2,h3,p,strong,td,li,a,[dir=auto],.chip-text,.fl-chip,.item-card-text small")) {
        for (const node of el.childNodes) {
          if (node.nodeType !== 3 || !node.textContent.trim()) continue;
          saved.set(node, node.textContent);
          node.textContent = sample;
        }
      }
    }
    const boxes = [];
    for (const el of document.body.querySelectorAll("*")) {
      if (!el.offsetWidth || !el.offsetHeight || !el.textContent.trim() || el.closest(".sr-only,textarea,select,script,style")) continue;
      const style = getComputedStyle(el);
      if (style.visibility !== "visible") continue;
      let parent = el.parentElement;
      while (parent && ["inline", "contents"].includes(getComputedStyle(parent).display)) parent = parent.parentElement;
      if (!parent) continue;
      const rect = el.getBoundingClientRect();
      const bounds = parent.getBoundingClientRect();
      const scroll = el.scrollWidth, client = el.clientWidth;
      if (scroll <= client && rect.left >= bounds.left && rect.right <= bounds.right) continue;
      boxes.push({
        selector: selector(el), scroll, client, scrolling: scrolls(style),
        truncated: style.overflowX === "hidden" && (style.textOverflow === "ellipsis" || style.webkitLineClamp !== "none"),
        left: rect.left, right: rect.right, parentLeft: bounds.left, parentRight: bounds.right,
        parentScrolls: scrolls(getComputedStyle(parent)),
      });
    }
    const root = document.documentElement;
    return { boxes, pageScroll: root.scrollWidth > root.clientWidth };
  } finally {
    for (const [node, value] of saved) node.textContent = value;
  }
}

async function audit(page, label) {
  await page.evaluate(() => document.fonts.ready);
  for (const [i, sample] of ["", ...fixtures].entries()) {
    const result = await page.evaluate(measure, sample);
    if (result.pageScroll) problems.add(label + " html page-scroll");
    for (const box of result.boxes) {
      const reasons = violations(box);
      if (reasons.length) problems.add([label, "fixture=" + i, box.selector, ...reasons].join(" "));
    }
  }
}

try {
  for (const [locale, dir] of [["he", "rtl"], ["en", "ltr"]])
  for (const width of widths) {
    for (const { hash, embed } of screens) {
      const label = [locale, width, hash, embed ? "chat" : "page"].join(" ");
      const page = await browser.newPage({ viewport: { width, height: 900 }, locale: locale === "he" ? "he-IL" : "en-US" });
      page.setDefaultTimeout(6000);
      try {
        await page.addInitScript(l => localStorage.setItem("locale", l), locale);
        await page.route("**/*", route => {
          const url = new URL(route.request().url());
          if (url.origin !== origin) return route.abort();
          if (url.pathname !== "/api/conversations/overflow") return route.continue();
          const at = new Date().toISOString();
          return route.fulfill({ json: {
            id: "overflow", title: fixtures[0], kind: "chat", mode: "auto-edit", createdAt: at, updatedAt: at,
            session: { id: "overflow", status: "idle", pendingApprovals: [], pendingQuestions: [], grants: [] },
            events: [
              { seq: 1, at, type: "user", text: fixtures.join("\n") },
              { seq: 2, at, type: "assistant", turn: 1, text: embed ? "[בדיקה](" + hash + ")" : fixtures.join("\n") },
            ],
          } });
        });
        const root = page.locator(embed ? ".page-panel-body" : "#root");
        async function openScreen() {
          await page.goto(origin + "/" + (embed ? "#/c/overflow" : hash));
          await page.locator("html[dir=" + dir + "][lang=" + locale + "] body").waitFor();
          await page.locator("[data-boot-wait]").waitFor({ state: "detached" });
          if (embed) await page.locator(hash === "#/health" ? ".health-chat-card" : ".item-card").first().click();
          await root.locator(":scope > *").first().waitFor({ state: "attached" });
          await page.waitForTimeout(500);
        }
        await openScreen();
        await audit(page, label);
        const tabs = root.locator('[role="tab"]:visible, :is(.tabs,.pc-tabs,.ue-tabs,.logs-tabs,.store-tabs,.study-more-tabs) > :is(button,a):visible');
        const count = await tabs.count();
        for (let i = 0; i < count; i++) {
          try {
            if (i) {
              await page.goto("about:blank");
              await openScreen();
            }
            const tab = tabs.nth(i);
            if (!await tab.isEnabled()) continue;
            await tab.click();
            await page.waitForTimeout(300);
            await audit(page, label + " tab=" + i);
          } catch (error) {
            problems.add(label + " tab=" + i + " " + error.message.split("\n")[0]);
          }
        }
      } catch (error) {
        problems.add(label + " " + error.message.split("\n")[0]);
      } finally {
        await page.close();
      }
    }
  }
} finally {
  await browser.close();
}
for (const problem of problems) console.error(problem);
console.log(widths.length * screens.length * 2, "visits,", problems.size, "problems");
if (problems.size) process.exitCode = 1;
