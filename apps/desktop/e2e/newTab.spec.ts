import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { type ElectronApplication, expect, type Page, test } from "@playwright/test";

import { TAB_STRIP_HEIGHT } from "@ging/webview/desktop/window/protocol";

import { type FixtureRepo, isolatedGitEnv, makeFixtureRepo } from "./fixtureRepo";
import { APP_DIR, launchApp } from "./launch";
import { answerFolderDialog, clickMenu } from "./mainProcess";
import {
  focusedNewTabPage,
  focusedTabPage,
  newTabPage,
  stripTabs,
  tabPage,
  windowPage
} from "./tabPages";

// The new tab (#501; GLOSSARY.md's New tab): a Tab on no repository yet, its
// Welcome page in a view of its own. A repository opened from it takes its
// place; the window always has one where it would have none; the next
// session brings back the repositories' Tabs and never a new tab. Driven as a
// user drives it — the strip, the Welcome page, the menu — and read off the
// pages and the window (ADR-0032).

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

function fixtureRepo(): FixtureRepo {
  const repo = makeFixtureRepo(env);
  cleanUp.push(repo.path);
  return repo;
}

/** The views in the window over its own page, each by its page's address
 *  and where it starts: the Tab in front's alone. */
function viewsInWindow(electronApp: ElectronApplication) {
  return electronApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].contentView.children.map((view) => ({
      url: (view as Electron.WebContentsView).webContents.getURL(),
      top: view.getBounds().y
    }))
  );
}

/** The menu's New Tab with a repository's Tab in front opens an empty new
 *  tab (#502). Its page. (The menu's Clone, its URL prompt dismissed, no
 *  longer leaves one: the Tab it was asked from comes back, #588.) */
async function openEmptyNewTab(electronApp: ElectronApplication, count: number): Promise<Page> {
  expect(await clickMenu(electronApp, "ging.newTab")).toBe(true);
  const welcome = await focusedNewTabPage(electronApp, count);
  await expect(welcome.locator(".welcomeActions")).toBeVisible();
  return welcome;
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

test("with nothing to open, the window starts on one new tab, focused, its Welcome page in a view of its own below the strip", async () => {
  const electronApp = await launch();
  const window = await windowPage(electronApp);

  await expect(window.locator("#tabStrip")).toBeVisible();
  const [newTab, ...others] = await stripTabs(window);
  expect(others).toEqual([]);
  expect(newTab).toMatchObject({ title: "New Tab", focused: true });
  const entry = window.locator(`#tabStrip .tab[data-tab-id="${newTab.id}"]`);
  await expect(entry).toHaveClass(/newTab/);
  await expect(entry.locator(".tabClose")).toHaveCount(1);
  // The window's own page is the strip alone.
  await expect(window.locator("#welcome")).toHaveCount(0);

  // The Welcome page's entries and why nothing opened, in the new tab's view.
  const welcome = await newTabPage(electronApp, newTab.id);
  await Promise.all(
    ["Open Folder...", "Clone Repository...", "Initialize Repository..."].map((name) =>
      expect(welcome.getByRole("button", { name })).toBeVisible()
    )
  );
  await expect(welcome.locator(".recent h3")).toHaveText("Recent");
  expect(await viewsInWindow(electronApp)).toEqual([{ url: welcome.url(), top: TAB_STRIP_HEIGHT }]);
  expect(await closeAndReadLog()).not.toContain("ERROR:");
});

test("a repository opened from a new tab takes its place, or — open in a Tab already — that Tab comes forward and the new tab goes", async () => {
  const [opened, another] = [fixtureRepo(), fixtureRepo()];
  const electronApp = await launch("--repo", opened.path);
  const window = await windowPage(electronApp);
  await focusedTabPage(electronApp);
  const [openedTab] = await stripTabs(window);

  // A new tab beside it, whose recent list has the repository open already.
  let welcome = await openEmptyNewTab(electronApp, 2);
  const [, first] = await stripTabs(window);
  expect(first).toMatchObject({ title: "New Tab", focused: true });
  await welcome.locator(".recentOpen", { hasText: path.basename(opened.path) }).click();

  // Its Tab in front, and the new tab gone: one Tab on a repository.
  await expect
    .poll(() => stripTabs(window))
    .toEqual([{ id: openedTab.id, title: path.basename(opened.path), focused: true }]);

  // Another new tab; a repository with no Tab yet opens where it stands.
  welcome = await openEmptyNewTab(electronApp, 2);
  const [, second] = await stripTabs(window);
  await answerFolderDialog(electronApp, another.path);
  await welcome.getByRole("button", { name: "Open Folder..." }).click();
  await expect
    .poll(() => stripTabs(window))
    .toEqual([
      { id: openedTab.id, title: path.basename(opened.path), focused: false },
      { id: second.id, title: path.basename(another.path), focused: true }
    ]);
  // The same view, now on the graph.
  const page = await tabPage(electronApp, second.id);
  expect(page).toBe(welcome);
  await expect(page.locator("html")).toHaveAttribute("data-ging-page", "graph");
  await expect(page.locator("#commitTable tr.commit")).toHaveCount(another.commits.length);
  expect(await closeAndReadLog()).not.toContain("ERROR:");
});

test("closing the only new tab opens another in its place: the window always has a Tab", async () => {
  const electronApp = await launch();
  const window = await windowPage(electronApp);
  await focusedNewTabPage(electronApp);
  const [only] = await stripTabs(window);

  await window.locator(`#tabStrip .tab[data-tab-id="${only.id}"] .tabClose`).click();

  await expect
    .poll(async () => (await stripTabs(window)).map(({ id }) => id === only.id))
    .toEqual([false]);
  const [replacement] = await stripTabs(window);
  expect(replacement).toMatchObject({ title: "New Tab", focused: true });
  const welcome = await focusedNewTabPage(electronApp);
  await expect(welcome.locator(".welcomeActions")).toBeVisible();
  expect(await closeAndReadLog()).not.toContain("ERROR:");
});

test("the next session brings back the repositories' Tabs, a standalone worktree Tab among them, and no new tab", async () => {
  const repo = fixtureRepo();
  const worktree = `${repo.path}-side`;
  cleanUp.push(worktree);
  execFileSync("git", ["worktree", "add", "-b", "side", worktree], {
    cwd: repo.path,
    env,
    stdio: "pipe"
  });
  const listed = realpathSync.native(worktree).replace(/\\/g, "/");
  let electronApp = await launch("--repo", repo.path);
  let window = await windowPage(electronApp);
  const page = await focusedTabPage(electronApp);
  await expect(page.locator("#commitTable tr.commit")).toHaveCount(repo.commits.length);

  // The linked worktree in a Tab of its own (#516), then a new tab after both.
  await page.locator(`#worktreesView .sideViewRow[data-path="${listed}"]`).click({
    button: "right"
  });
  await page.locator("#contextMenu .contextMenuItem", { hasText: "Open in New Tab" }).click();
  await expect.poll(async () => (await stripTabs(window)).length).toBe(2);
  const repoTitles = (await stripTabs(window)).map(({ title }) => title);
  await openEmptyNewTab(electronApp, 3);
  expect((await stripTabs(window)).map(({ title }) => title)).toEqual([...repoTitles, "New Tab"]);
  await closeAndReadLog();

  electronApp = await launch();
  window = await windowPage(electronApp);
  await expect
    .poll(async () => (await stripTabs(window)).map(({ title }) => title))
    .toEqual(repoTitles);
  await expect(window.locator("#tabStrip .tab.newTab")).toHaveCount(0);
  expect(await closeAndReadLog()).not.toContain("ERROR:");
});

test("the menu's Clone or Init cancelled as it asks puts back the Tab it was asked from, the new tab opened for it gone (#588)", async () => {
  const repo = fixtureRepo();
  const electronApp = await launch("--repo", repo.path);
  const window = await windowPage(electronApp);
  await focusedTabPage(electronApp);
  const [repoTab] = await stripTabs(window);
  const onlyRepoTab = [{ id: repoTab.id, title: path.basename(repo.path), focused: true }];

  // Clone: asked in a new tab opened for it, its URL prompt dismissed.
  expect(await clickMenu(electronApp, "ging.cloneRepository")).toBe(true);
  const welcome = await focusedNewTabPage(electronApp, 2);
  await expect(welcome.locator("#hostPrompt")).toBeVisible();
  await welcome.keyboard.press("Escape");
  await expect.poll(() => stripTabs(window)).toEqual(onlyRepoTab);

  // Init: asked in a new tab opened for it, its folder dialog cancelled once
  // the new tab is there.
  await electronApp.evaluate(({ dialog }) => {
    const held = globalThis as { gingCancelFolder?: () => void };
    dialog.showOpenDialog = (() =>
      new Promise((resolve) => {
        held.gingCancelFolder = () => resolve({ canceled: true, filePaths: [] });
      })) as typeof dialog.showOpenDialog;
  });
  expect(await clickMenu(electronApp, "ging.initRepository")).toBe(true);
  await focusedNewTabPage(electronApp, 2);
  await electronApp.evaluate(() => {
    (globalThis as { gingCancelFolder?: () => void }).gingCancelFolder?.();
  });
  await expect.poll(() => stripTabs(window)).toEqual(onlyRepoTab);
  expect(await closeAndReadLog()).not.toContain("ERROR:");
});
