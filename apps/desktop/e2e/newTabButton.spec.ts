import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { type ElectronApplication, expect, test } from "@playwright/test";

import { type FixtureRepo, isolatedGitEnv, makeFixtureRepo } from "./fixtureRepo";
import { APP_DIR, launchApp } from "./launch";
import { answerFolderDialog, clickMenu } from "./mainProcess";
import { focusedNewTabPage, focusedTabPage, stripTabs, tabPage, windowPage } from "./tabPages";

// The strip's + button and the menu's New Tab on CmdOrCtrl+T (#502): one
// command, a new tab focused (#501's), from which a repository opens. An
// empty new tab there already is focused rather than another opened beside
// it (ruling 502-1). Driven as a user drives it — the strip's button, the
// menu — and read off the pages and the main process's menu (ADR-0032).

let scratch: string;
let env: NodeJS.ProcessEnv;
let app: ElectronApplication | null = null;
let cleanUp: string[] = [];

async function launch(...args: string[]): Promise<ElectronApplication> {
  app = await launchApp(
    ["--lang=en-US", APP_DIR, `--user-data-dir=${path.join(scratch, "userData")}`, ...args],
    env
  );
  return app;
}

/** Close the app, once it has written its log out, and read the log. */
async function closeAndReadLog(): Promise<string> {
  await app?.close();
  app = null;
  return readFileSync(path.join(scratch, "userData", "logs", "main.log"), "utf8");
}

/** The window's page once its one Tab shows `repo`'s graph: until then, the
 *  launch's repository is still taking the place of the window's first new
 *  tab (#501). New Tab pressed in that gap opens another all the same
 *  (tabWindow.test.ts pins it); these tests start after it, so the strip
 *  they read is the one they made. */
async function windowOnGraph(electronApp: ElectronApplication, repo: FixtureRepo) {
  const window = await windowPage(electronApp);
  const page = await focusedTabPage(electronApp);
  await expect(page.locator("html")).toHaveAttribute("data-ging-page", "graph");
  await expect(page.locator("#commitTable tr.commit")).toHaveCount(repo.commits.length);
  return window;
}

function fixtureRepo(): FixtureRepo {
  const repo = makeFixtureRepo(env);
  cleanUp.push(repo.path);
  return repo;
}

test.beforeEach(() => {
  scratch = mkdtempSync(path.join(os.tmpdir(), "ging-e2e-"));
  env = isolatedGitEnv(path.join(scratch, "home"));
  cleanUp = [];
});

test.afterEach(async () => {
  await app?.close();
  app = null;
  [scratch, ...cleanUp].forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

test("the + button opens a new tab after the others, focused, and a repository opens from it", async () => {
  const [first, second] = [fixtureRepo(), fixtureRepo()];
  const electronApp = await launch("--repo", first.path);
  const window = await windowOnGraph(electronApp, first);
  const [firstTab] = await stripTabs(window);

  const button = window.getByRole("button", { name: "New Tab" });
  await expect(button).toHaveAttribute("title", "New Tab");
  await button.click();

  const welcome = await focusedNewTabPage(electronApp, 2);
  const [, opened] = await stripTabs(window);
  expect(opened).toMatchObject({ title: "New Tab", focused: true });

  // Open Folder from its Welcome page: the new tab becomes that repository's.
  await answerFolderDialog(electronApp, second.path);
  await welcome.getByRole("button", { name: "Open Folder..." }).click();
  await expect
    .poll(() => stripTabs(window))
    .toEqual([
      { id: firstTab.id, title: path.basename(first.path), focused: false },
      { id: opened.id, title: path.basename(second.path), focused: true }
    ]);
  const page = await tabPage(electronApp, opened.id);
  await expect(page.locator("html")).toHaveAttribute("data-ging-page", "graph");
  await expect(page.locator("#commitTable tr.commit")).toHaveCount(second.commits.length);
  expect(await closeAndReadLog()).not.toContain("ERROR:");
});

test("with an empty new tab there already, the + button and the menu's New Tab focus it instead of opening another (ruling 502-1)", async () => {
  const repo = fixtureRepo();
  const electronApp = await launch("--repo", repo.path);
  const window = await windowOnGraph(electronApp, repo);
  const [repoTab] = await stripTabs(window);
  const button = window.getByRole("button", { name: "New Tab" });

  await button.click();
  await focusedNewTabPage(electronApp, 2);
  const [, blank] = await stripTabs(window);

  // Pressed again with it in front: still the one new tab, still in front.
  await button.click();
  await focusedNewTabPage(electronApp, 2);
  expect(await stripTabs(window)).toEqual([
    { id: repoTab.id, title: path.basename(repo.path), focused: false },
    { id: blank.id, title: "New Tab", focused: true }
  ]);

  // With the repository's Tab in front, the menu's New Tab — the same
  // command — brings that new tab forward rather than opening a third.
  await window.locator(`#tabStrip .tab[data-tab-id="${repoTab.id}"]`).click();
  await expect.poll(async () => (await stripTabs(window))[0].focused).toBe(true);
  expect(await clickMenu(electronApp, "ging.newTab")).toBe(true);
  await expect
    .poll(() => stripTabs(window))
    .toEqual([
      { id: repoTab.id, title: path.basename(repo.path), focused: false },
      { id: blank.id, title: "New Tab", focused: true }
    ]);
  expect(await closeAndReadLog()).not.toContain("ERROR:");
});

test("the menu's New Tab is on CmdOrCtrl+T and opens a new tab when there is none", async () => {
  const repo = fixtureRepo();
  const electronApp = await launch("--repo", repo.path);
  const window = await windowOnGraph(electronApp, repo);

  const accelerator = await electronApp.evaluate(
    ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("ging.newTab")?.accelerator ?? null
  );
  expect(accelerator).toBe("CmdOrCtrl+T");

  expect(await clickMenu(electronApp, "ging.newTab")).toBe(true);
  await focusedNewTabPage(electronApp, 2);
  expect((await stripTabs(window)).map(({ title, focused }) => ({ title, focused }))).toEqual([
    { title: path.basename(repo.path), focused: false },
    { title: "New Tab", focused: true }
  ]);
  expect(await closeAndReadLog()).not.toContain("ERROR:");
});
