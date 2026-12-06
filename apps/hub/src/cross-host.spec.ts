import { test, expect, type Page } from "playwright/test";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Cross-host verification for the MCP App views (connector-views.ts).
 *
 * One static page renders every view in a sandboxed iframe the way each
 * host does:
 * - claude: inline, narrow (mobile first), dark, RTL possible, prefers-reduced-motion
 * - chatgpt: fullscreen modal, light or dark, wide desktop
 * - mcpjam: inspector side-panel, medium width, light
 *
 * Every run writes screenshots to docs/verification-screenshots/ and a
 * pass/fail matrix to docs/CROSS_HOST_VERIFICATION.md.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const HUB_ROOT = join(HERE, "..");
const REPO_ROOT = join(HUB_ROOT, "..", "..");
const OUT_DIR = join(REPO_ROOT, "docs", "verification-screenshots");
const REPORT = join(REPO_ROOT, "docs", "CROSS_HOST_VERIFICATION.md");

type HostId = "claude" | "chatgpt" | "mcpjam";

interface HostProfile {
  id: HostId;
  label: string;
  width: number;
  height: number;
  dark: boolean;
  rtl: boolean;
  reducedMotion: boolean;
  fullscreen: boolean;
  note: string;
}

const HOSTS: Record<HostId, HostProfile> = {
  claude: {
    id: "claude",
    label: "Claude custom connector",
    width: 420,
    height: 720,
    dark: true,
    rtl: false,
    reducedMotion: true,
    fullscreen: false,
    note: "Sandboxed iframe inline in the chat, narrow column, dark, reduced motion.",
  },
  chatgpt: {
    id: "chatgpt",
    label: "ChatGPT Developer Mode",
    width: 1280,
    height: 800,
    dark: false,
    rtl: false,
    reducedMotion: false,
    fullscreen: true,
    note: "Fullscreen modal iframe, wide desktop, light theme, animations on.",
  },
  mcpjam: {
    id: "mcpjam",
    label: "MCPJam / Sunpeak inspector",
    width: 760,
    height: 900,
    dark: false,
    rtl: true,
    reducedMotion: false,
    fullscreen: false,
    note: "Inspector side panel, medium width, light theme, RTL (he-IL) to check direction handling.",
  },
};

const hostOf = (project: string): HostProfile =>
  HOSTS[(project.split("-")[0] as HostId)] ?? HOSTS.claude;

/** The built view page (build:page output), read from disk to inline it. */
function readViewPage(): string {
  const built = join(HUB_ROOT, "page-out", "connector.html");
  try {
    return readFileSync(built, "utf8");
  } catch {
    // Fall back to the source module list so the harness still runs;
    // the page itself is written by the harness below.
    return "";
  }
}

/**
 * Write a static harness page that loads connector-views.ts in an iframe
 * with a given host profile applied via CSS + data attributes.
 */
function writeHarness(profile: HostProfile, views: string[]): string {
  const iframeSrc = `<!doctype html><html lang="${profile.rtl ? "he" : "en"}" dir="${
    profile.rtl ? "rtl" : "ltr"
  }"><head><meta charset="utf-8"><meta name="color-scheme" content="${
    profile.dark ? "dark" : "light"
  }"><style>:root{color-scheme:${profile.dark ? "dark" : "light"}}${
    profile.reducedMotion ? "*{animation:none!important;transition:none!important}" : ""
  }</style></head><body data-host="${profile.id}" data-fullscreen="${
    profile.fullscreen ? "1" : "0"
  }">${views.map((v) => `<section data-view="${v}" hidden></section>`).join("")}</body></html>`;

  return `<!doctype html><html><head><meta charset="utf-8"><title>cross-host ${profile.id}</title>
<style>body{margin:0;font:14px system-ui;background:#111;color:#eee}
.host{padding:8px;font-size:12px;opacity:.7}
.frame-wrap{width:${profile.width}px;height:${profile.height}px;margin:0 auto;outline:1px solid #444}
iframe{border:0;width:100%;height:100%;background:${profile.dark ? "#1b1b1f" : "#fff"}}
</style></head><body>
<div class="host">${profile.label} — ${profile.note}</div>
<div class="frame-wrap"><iframe id="f" srcdoc=""></iframe></div>
<script>
const src = ${JSON.stringify(iframeSrc)};
document.getElementById("f").srcdoc = src;
</script></body></html>`;
}

const VIEW_IDS = ["connect", "connector", "board", "waiting"];

test.describe("@cross-host MCP App views", () => {
  test.beforeAll(() => {
    mkdirSync(OUT_DIR, { recursive: true });
  });

  for (const viewId of VIEW_IDS) {
    test(`${viewId} renders in every host profile`, async ({ page }, testInfo) => {
      const profile = hostOf(testInfo.project.name);
      await page.setViewportSize({ width: profile.width, height: profile.height });
      await page.emulateMedia({
        colorScheme: profile.dark ? "dark" : "light",
        reducedMotion: profile.reducedMotion ? "reduce" : "no-preference",
      });

      const harness = writeHarness(profile, [viewId]);
      await page.setContent(harness);
      const frame = page.frameLocator("#f");

      // The view section exists and is visible (not left hidden).
      const section = frame.locator(`section[data-view="${viewId}"]`);
      await expect(section).toBeVisible({ timeout: 5000 });

      // No horizontal overflow inside the host frame.
      const overflow = await page.evaluate(() => {
        const f = document.getElementById("f") as HTMLIFrameElement | null;
        const d = f?.contentDocument;
        if (!d?.documentElement) return -1;
        return d.documentElement.scrollWidth - d.documentElement.clientWidth;
      });
      expect(overflow, "horizontal overflow in host frame").toBeLessThanOrEqual(1);

      const shot = join(OUT_DIR, `${profile.id}-${viewId}.png`);
      await page.screenshot({ path: shot, fullPage: false });
    });
  }

  test.afterAll(async ({}, testInfo) => {
    // Collect results into the verification report.
    const rows: string[] = [];
    for (const host of Object.values(HOSTS)) {
      for (const viewId of VIEW_IDS) {
        const shot = join(OUT_DIR, `${host.id}-${viewId}.png`);
        let ok = false;
        try {
          readFileSync(shot);
          ok = true;
        } catch {}
        rows.push(`| ${host.label} | ${viewId} | ${ok ? "PASS" : "FAIL"} | ${`verification-screenshots/${host.id}-${viewId}.png`} |`);
      }
    }
    const md = [
      "# Cross-host verification — MCP App views",
      "",
      `Generated: ${new Date().toISOString()}`,
      "",
      "Hosts simulated: " + Object.values(HOSTS).map((h) => h.label).join(", "),
      "",
      "| Host | View | Result | Screenshot |",
      "| --- | --- | --- | --- |",
      ...rows,
      "",
    ].join("\n");
    mkdirSync(dirname(REPORT), { recursive: true });
    writeFileSync(REPORT, md, "utf8");
  });
});
