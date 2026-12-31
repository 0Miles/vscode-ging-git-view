import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { type ElectronApplication, expect, type Page, test } from "@playwright/test";

import { type FixtureRepo, isolatedGitEnv, makeFixtureRepo } from "./fixtureRepo";
import { APP_DIR, launchApp } from "./launch";
import { clickMenu, pressAsKeyboard } from "./mainProcess";
import { firstGraphDrawn, focusedNewTabPage, focusedTabPage } from "./tabPages";

// The command palette (ADR-0051) through the main process: the menu's entry and
// the page's own key open it on the Tab in front, whatever that Tab shows; the
// command chosen runs, and is offered first the next time. How it filters and
// is dismissed is e2e/webview's.

let scratch: string;
let env: NodeJS.ProcessEnv;
let repo: FixtureRepo;
let app: ElectronApplication | null = null;

test.beforeEach(() => {
  scratch = mkdtempSync(path.join(os.tmpdir(), "ging-e2e-"));
  env = isolatedGitEnv(path.join(scratch, "home"));
  repo = makeFixtureRepo(env);
});

test.afterEach(async () => {
  await app?.close();
  app = null;
  [scratch, repo.path].forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

const rows = (page: Page) => page.locator("#hostPrompt .hostPromptItem").filter({ visible: true });

/** Type `query` into the palette on `page` and run the command it leaves. */
async function run(page: Page, query: string, command: string) {
  await page.locator("#hostPrompt .hostPromptFilter").fill(query);
  await expect(rows(page).locator(".hostPromptItemLabel")).toHaveText([command]);
  await page.locator("#hostPrompt .hostPromptFilter").press("Enter");
}

test("the palette opens on a graph, a new tab and the settings, and runs the command chosen", async () => {
  const electronApp = await launchApp(
    // English whatever the machine's locale, so the page's words can be read.
    [
      "--lang=en-US",
      APP_DIR,
      `--user-data-dir=${path.join(scratch, "userData")}`,
      "--repo",
      repo.path
    ],
    env
  );
  app = electronApp;
  const graph = await focusedTabPage(electronApp);
  await firstGraphDrawn(graph, repo.commits.length);

  expect(await clickMenu(electronApp, "ging.commandPalette")).toBe(true);
  await run(graph, "new tab", "File: New Tab");

  // The page's own key, on the new tab: the command just run comes first, and
  // what needs a graph is not offered.
  const newTab = await focusedNewTabPage(electronApp, 2);
  const modifier = process.platform === "darwin" ? "meta" : "control";
  await pressAsKeyboard(electronApp, newTab, "P", [modifier, "shift"]);
  await expect(newTab.locator("#hostPrompt .hostPromptGroup").first()).toHaveText("recently used");
  await expect(rows(newTab).first()).toContainText("File: New Tab");
  await expect(rows(newTab).filter({ hasText: "View Reflog" })).toHaveCount(0);
  const opened = electronApp.waitForEvent("window");
  const mac = process.platform === "darwin";
  await run(newTab, "settings", mac ? "GING: Settings..." : "File: Settings...");

  const settings = await opened;
  await expect(settings.locator("html")).toHaveAttribute("data-ging-page", "settings");
  expect(await clickMenu(electronApp, "ging.commandPalette")).toBe(true);
  await expect(rows(settings).first()).toContainText("Settings...");

  await app.close();
  app = null;
  const log = readFileSync(path.join(scratch, "userData", "logs", "main.log"), "utf8");
  expect(log).not.toContain("ERROR:");
});
