import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { type ElectronApplication, expect, test } from "@playwright/test";

import { type FixtureRepo, isolatedGitEnv, makeFixtureRepo } from "./fixtureRepo";
import { APP_DIR, launchApp } from "./launch";
import { answerFolderDialog, clickMenu, openSettings, settingRow } from "./mainProcess";
import {
  focusedNewTabPage,
  focusedTabPage,
  focusTab,
  forgetKeyboard,
  keyboardInTab,
  noteKeyboard,
  stripTabs,
  tabPage,
  windowPage
} from "./tabPages";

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

/** Count, from now on, how often the app asks for its window — the one
 *  whose page is the strip — to come forward. The test's windows never take
 *  the keyboard (quietWindows.js): the call itself is what is read. */
function noteWindowForward(electronApp: ElectronApplication): Promise<void> {
  return electronApp.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((one) => {
      const url = one.webContents.getURL();
      return (
        URL.canParse(url) && new URL(url).protocol === "ging:" && new URL(url).pathname === "/"
      );
    });
    if (window === undefined) throw new Error("no window on the strip's page");
    const noted = globalThis as { gingWindowForward?: number };
    noted.gingWindowForward = 0;
    const focus = window.focus.bind(window);
    window.focus = () => {
      noted.gingWindowForward = (noted.gingWindowForward ?? 0) + 1;
      focus();
    };
  });
}

/** How often the window was asked to come forward (`noteWindowForward`). */
const windowForward = (electronApp: ElectronApplication) =>
  electronApp.evaluate(() => (globalThis as { gingWindowForward?: number }).gingWindowForward ?? 0);

/** The menu's New Tab's accelerator as the main process holds it, or null. */
const newTabAccelerator = (electronApp: ElectronApplication) =>
  electronApp.evaluate(
    ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("ging.newTab")?.accelerator || null
  );

test("New Tab brings the window forward with the keyboard in the new tab, one in front already and from the settings' Tab alike (#588)", async () => {
  const repo = fixtureRepo();
  const electronApp = await launch("--repo", repo.path);
  const window = await windowOnGraph(electronApp, repo);
  const [repoTab] = await stripTabs(window);
  await noteKeyboard(electronApp);
  await noteWindowForward(electronApp);
  const button = window.getByRole("button", { name: "New Tab" });

  await button.click();
  await focusedNewTabPage(electronApp, 2);
  const [, blank] = await stripTabs(window);
  await expect.poll(() => keyboardInTab(electronApp, blank.id)).toBe(true);

  // Pressed again with it in front: nothing moves on the strip, and the
  // keyboard leaves the + button for the new tab's page all the same.
  await forgetKeyboard(electronApp);
  await button.click();
  await expect.poll(() => keyboardInTab(electronApp, blank.id)).toBe(true);
  const strip = [
    { id: repoTab.id, title: path.basename(repo.path), focused: false },
    { id: blank.id, title: "New Tab", focused: true }
  ];
  expect(await stripTabs(window)).toEqual(strip);

  // From the settings' Tab, where CmdOrCtrl+T is the menu's New Tab too: the
  // new tab there is comes in front of it, the keyboard in it.
  await openSettings(electronApp);
  const [, , settingsTab] = await stripTabs(window);
  expect(settingsTab).toMatchObject({ title: "Settings", focused: true });
  const before = await windowForward(electronApp);
  await forgetKeyboard(electronApp);
  expect(await clickMenu(electronApp, "ging.newTab")).toBe(true);
  await expect.poll(() => windowForward(electronApp)).toBeGreaterThan(before);
  await expect.poll(() => keyboardInTab(electronApp, blank.id)).toBe(true);
  expect(await stripTabs(window)).toEqual([...strip, { ...settingsTab, focused: false }]);
  expect(await closeAndReadLog()).not.toContain("ERROR:");
});

test("a graph shortcut set to CTRL/CMD + T takes the key from the menu's New Tab, which still opens one, and gives it back once set otherwise (ruling 588-1)", async () => {
  const repo = fixtureRepo();
  const electronApp = await launch("--repo", repo.path);
  const window = await windowOnGraph(electronApp, repo);
  expect(await newTabAccelerator(electronApp)).toBe("CmdOrCtrl+T");

  const settings = await openSettings(electronApp);
  const find = settingRow(settings, "ging-git-view.shortcuts.find").locator("select");
  await find.selectOption({ label: "CTRL/CMD + T" });
  await expect.poll(() => newTabAccelerator(electronApp)).toBeNull();

  expect(await clickMenu(electronApp, "ging.newTab")).toBe(true);
  await focusedNewTabPage(electronApp, 3);
  const strip = await stripTabs(window);
  expect(strip.map(({ title }) => title)).toEqual([
    path.basename(repo.path),
    "Settings",
    "New Tab"
  ]);

  await focusTab(window, strip[1].id);
  await find.selectOption({ label: "CTRL/CMD + F" });
  await expect.poll(() => newTabAccelerator(electronApp)).toBe("CmdOrCtrl+T");
  expect(await closeAndReadLog()).not.toContain("ERROR:");
});
