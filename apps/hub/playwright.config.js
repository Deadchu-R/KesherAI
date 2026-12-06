import { defineConfig } from "playwright/test";

/**
 * Cross-host verification suite for the MCP App views (connector-views.ts).
 * Simulates how three hosts render the views: Claude custom connector,
 * ChatGPT Developer Mode, and the Sunpeak/MCPJam inspector.
 * Run: npx playwright test --config=apps/hub/playwright.config.js --grep "@cross-host"
 */
export default defineConfig({
  testDir: "./src",
  testMatch: "**/*.spec.ts",
  timeout: 30_000,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  outputDir: "../../docs/verification-screenshots",
  use: {
    channel: "chrome",
    screenshot: "only-on-failure",
    trace: "off",
  },
  projects: [
    {
      name: "claude-connector",
      use: {
        hostId: "claude",
      },
    },
    {
      name: "chatgpt-devmode",
      use: {
        hostId: "chatgpt",
      },
    },
    {
      name: "mcpjam-inspector",
      use: {
        hostId: "mcpjam",
      },
    },
  ],
});
