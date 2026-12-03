import path from "node:path";

import { defineConfig, devices } from "@playwright/test";

/** The tag of a test that measures a scrollbar (`DRAWS_SCROLLBARS` in
 *  harness.ts). */
const SCROLLBARS = /@scrollbars/;

// The webview E2E: the harness page (scripts/webview-harness.js) in Playwright's
// Chromium, one run per webview entry (ADR-0031). It drives the page alone —
// the host's half is the harness's canned answers, not a real host.
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  outputDir: path.resolve(__dirname, "../../out/webview-e2e"),
  forbidOnly: Boolean(process.env.CI),
  // The harness pages, built once for every spec (harness.ts).
  globalSetup: path.resolve(__dirname, "globalSetup.ts"),
  reporter: "list",
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] }, grepInvert: SCROLLBARS },
    // The tests that measure a scrollbar (#500). Playwright starts a headless
    // Chromium with `--hide-scrollbars`, under which no scrollbar takes any
    // room, a page's own styled ones included; these get one that draws them.
    // Only these: a scrollbar drawn moves what the others lay out.
    {
      name: "chromium-scrollbars",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] }
      },
      grep: SCROLLBARS
    }
  ]
});
