import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { type ElectronApplication, expect, type Page, test } from "@playwright/test";

import { type FixtureRepo, isolatedGitEnv, makeFixtureRepo } from "./fixtureRepo";
import { APP_DIR, ELECTRON, launchApp } from "./launch";
import {
  answerFolderDialog,
  answerMessageBoxes,
  changesSent,
  clickMenu,
  folderDialogs,
  messageBoxes,
  noteChangesSent,
  shortenWaits
} from "./mainProcess";
import {
  firstGraphDrawn,
  focusedNewTabPage,
  focusedTabPage,
  stripTabs,
  windowPage
} from "./tabPages";

// The Welcome page's Open Folder and Initialize Repository, the menu's, and
// the recently opened list (#394), the Welcome page a new tab's (#501), the
// worktrees that changed last beside it (#763), and the scan directories
// (#765). The
// system's folder dialog cannot be clicked, so it is answered in its place
// through the seam the main process looks it up by (ADR-0032); the rest is
// read from the pages and the log.

const OPEN_FOLDER = "ging.openFolder";
const OPEN_RECENT = "ging.openRecent";
const INIT_REPOSITORY = "ging.initRepository";
const NEW_TAB = "ging.newTab";

let scratch: string;
let env: NodeJS.ProcessEnv;
let app: ElectronApplication | null = null;
let cleanUp: string[] = [];

/** English, and this test's user data folder: a later launch is a restart or
 *  a second instance of the same app. */
const appArgs = (...args: string[]) => [
  "--lang=en-US",
  APP_DIR,
  `--user-data-dir=${path.join(scratch, "userData")}`,
  ...args
];

async function launch(...args: string[]): Promise<ElectronApplication> {
  app = await launchApp(appArgs(...args), env);
  return app;
}

/** Launch the app again while it runs: the second instance hands its command
 *  line to the first and exits (#386). */
async function launchAgain(...args: string[]): Promise<void> {
  const sandbox = process.platform === "linux" ? ["--no-sandbox"] : [];
  const second = spawn(ELECTRON, [...sandbox, ...appArgs(...args)], { env, stdio: "ignore" });
  expect(await new Promise((resolve) => second.on("exit", resolve))).toBe(0);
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

/** `folder`'s repository as git spells it, which is how the app knows it. */
function spelled(folder: string): string {
  return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: folder, env })
    .toString()
    .trim();
}

/** The recent list as a new tab's Welcome page shows it. */
function recentList(welcome: Page) {
  return welcome.locator("#welcome .recentRepo").evaluateAll((rows) =>
    rows.map((row) => ({
      name: row.querySelector(".recentName")?.textContent ?? "",
      path: row.querySelector(".recentPath")?.textContent ?? "",
      missing: row.querySelector(".recentMissing")?.textContent ?? null
    }))
  );
}

/** The recent changes (#763) as a new tab's Welcome page shows them. */
function recentChanges(welcome: Page) {
  return welcome.locator("#welcome .changedOpen").evaluateAll((rows) =>
    rows.map((row) => ({
      path: row.querySelector(".changedPath")?.textContent ?? "",
      branch: row.querySelector(".changedBranch")?.textContent ?? "",
      dirty: row.querySelector(".changedMark.dirty") !== null
    }))
  );
}

/** Close every repository's Tab from the strip, as a user would: a new tab
 *  takes the last one's place (#501). Its Welcome page, once it shows. */
async function closeAllTabs(electronApp: ElectronApplication, window: Page): Promise<Page> {
  const close = window.locator("#tabStrip .tab:not(.newTab) .tabClose");
  const count = await close.count();
  if (count === 0) {
    const welcome = await focusedNewTabPage(electronApp);
    await expect(welcome.locator("#welcome .welcomeActions")).toBeVisible();
    return welcome;
  }
  await close.first().click();
  await expect(close).toHaveCount(count - 1);
  return closeAllTabs(electronApp, window);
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

test("Open Folder opens the folder's repository in a Tab, from the Welcome page and from the menu", async () => {
  const [first, second] = [fixtureRepo(), fixtureRepo()];
  const electronApp = await launch();
  const window = await windowPage(electronApp);
  const welcome = await focusedNewTabPage(electronApp);
  const [newTab] = await stripTabs(window);

  // A folder inside the repository: its repository opens, in the new tab's
  // place (#501).
  const inside = path.join(first.path, "sub");
  mkdirSync(inside);
  await answerFolderDialog(electronApp, inside);
  await welcome.getByRole("button", { name: "Open Folder..." }).click();
  const firstPage = await focusedTabPage(electronApp);
  await firstGraphDrawn(firstPage, first.commits.length);
  expect(await stripTabs(window)).toEqual([
    { id: newTab.id, title: path.basename(first.path), focused: true }
  ]);
  // Several folders may be chosen at once (#738's `pickFolders`).
  expect(await folderDialogs(electronApp)).toEqual([
    { properties: ["openDirectory", "createDirectory", "multiSelections"], buttonLabel: "Open" }
  ]);

  // With a repository's Tab in front, the menu's entry is the way (#396).
  await answerFolderDialog(electronApp, second.path);
  expect(await clickMenu(electronApp, OPEN_FOLDER)).toBe(true);
  const secondPage = await focusedTabPage(electronApp, 2);
  await firstGraphDrawn(secondPage, second.commits.length);
  expect((await stripTabs(window)).map(({ title, focused }) => ({ title, focused }))).toEqual([
    { title: path.basename(first.path), focused: false },
    { title: path.basename(second.path), focused: true }
  ]);

  // Open Recent lists both, the last opened first; its entry for the first
  // brings that one's Tab forward.
  const [firstPath, secondPath] = [spelled(first.path), spelled(second.path)];
  await expect
    .poll(() =>
      electronApp.evaluate(
        ({ Menu }, id) =>
          Menu.getApplicationMenu()
            ?.getMenuItemById(id)
            ?.submenu?.items.map((item) => item.id),
        OPEN_RECENT
      )
    )
    .toEqual([`${OPEN_RECENT}:${secondPath}`, `${OPEN_RECENT}:${firstPath}`]);
  expect(await clickMenu(electronApp, `${OPEN_RECENT}:${firstPath}`)).toBe(true);
  await expect
    .poll(async () => (await stripTabs(window)).map(({ focused }) => focused))
    .toEqual([true, false]);

  const logged = await closeAndReadLog();
  expect(logged).toContain(`open folder: opening ${spelled(first.path)}`);
  expect(logged).toContain(`open folder: opening ${spelled(second.path)}`);
  expect(logged).not.toContain("ERROR:");
});

test("the recent list keeps what was opened across a restart, the last first, and marks a folder that has gone", async () => {
  const [kept, gone] = [fixtureRepo(), fixtureRepo()];
  const [keptPath, gonePath] = [spelled(kept.path), spelled(gone.path)];
  // Both named on a command line: that is opening them too.
  let electronApp = await launch("--repo", gone.path);
  await focusedTabPage(electronApp);
  await launchAgain("--repo", kept.path);
  let window = await windowPage(electronApp);
  await focusedTabPage(electronApp, 2);
  const emptied = await closeAllTabs(electronApp, window);
  await expect
    .poll(() => recentList(emptied))
    .toEqual([
      { name: path.basename(kept.path), path: keptPath, missing: null },
      { name: path.basename(gone.path), path: gonePath, missing: null }
    ]);
  await closeAndReadLog();
  rmSync(gone.path, { recursive: true, force: true });

  // After a restart: still listed, the one whose folder has gone said to be.
  electronApp = await launch();
  window = await windowPage(electronApp);
  let welcome = await focusedNewTabPage(electronApp);
  await expect
    .poll(() => recentList(welcome))
    .toEqual([
      { name: path.basename(kept.path), path: keptPath, missing: null },
      { name: path.basename(gone.path), path: gonePath, missing: "Not found" }
    ]);
  await expect(welcome.locator(".recentRepo.missing")).toHaveCount(1);

  // Opening it says why it cannot, and leaves it listed; taking it off the
  // list is the user's.
  await answerMessageBoxes(electronApp);
  await welcome.locator(".recentOpen", { hasText: path.basename(gone.path) }).click();
  await expect
    .poll(() => messageBoxes(electronApp))
    .toEqual([
      expect.objectContaining({
        type: "error",
        detail: `Cannot open ${gonePath}: the folder is not there. Its disk may not be connected.`
      })
    ]);
  expect((await stripTabs(window)).map(({ title }) => title)).toEqual(["New Tab"]);
  await expect(welcome.locator(".recentRepo")).toHaveCount(2);
  await welcome
    .locator(".recentRepo", { hasText: path.basename(gone.path) })
    .locator(".recentForget")
    .click();
  await expect.poll(() => recentList(welcome)).toHaveLength(1);

  // The other opens from the list.
  await welcome.locator(".recentOpen", { hasText: path.basename(kept.path) }).click();
  const page = await focusedTabPage(electronApp);
  await firstGraphDrawn(page, kept.commits.length);
  await closeAllTabs(electronApp, window);
  const logged = await closeAndReadLog();
  expect(logged).toContain(`recent: cannot open ${gonePath} (missing)`);
  expect(logged).toContain(`recent: forgetting ${gonePath}`);
  expect(logged).not.toContain("ERROR:");

  // What was taken off the list stays off it.
  welcome = await focusedNewTabPage(await launch());
  await expect
    .poll(() => recentList(welcome))
    .toEqual([{ name: path.basename(kept.path), path: keptPath, missing: null }]);
});

test("the recent changes list every worktree of what was opened, and a row opens its worktree in its repository's Tab (#763)", async () => {
  const [repo, gone] = [fixtureRepo(), fixtureRepo()];
  const feature = path.join(scratch, "feature-wt");
  execFileSync("git", ["worktree", "add", feature, "feature"], { cwd: repo.path, env });
  const [main, linked, gonePath] = [repo.path, feature, gone.path].map(spelled);
  let electronApp = await launch("--repo", gone.path);
  await focusedTabPage(electronApp);
  await launchAgain("--repo", repo.path);
  let window = await windowPage(electronApp);
  await focusedTabPage(electronApp, 2);
  let welcome = await closeAllTabs(electronApp, window);

  // The linked worktree, never opened, is there beside its main one.
  await expect
    .poll(async () => (await recentChanges(welcome)).map((row) => row.path).toSorted())
    .toEqual([main, linked, gonePath].toSorted());
  expect((await recentChanges(welcome)).some((row) => row.dirty)).toBe(false);
  await closeAndReadLog();
  rmSync(gone.path, { recursive: true, force: true });

  // A file changed there, not committed: first when the page shows again; and
  // the repository whose folder has gone is not listed.
  writeFileSync(path.join(feature, "changed.txt"), "changed");
  electronApp = await launch();
  window = await windowPage(electronApp);
  welcome = await focusedNewTabPage(electronApp);
  await expect
    .poll(() => recentChanges(welcome))
    .toEqual([
      { path: linked, branch: "feature", dirty: true },
      { path: main, branch: "main", dirty: false }
    ]);

  // Its row: the new tab, where it stands, becomes the repository's Tab, on
  // that worktree.
  const [newTab] = await stripTabs(window);
  await welcome.locator(".changedOpen").first().click();
  await firstGraphDrawn(await focusedTabPage(electronApp));
  // Titled by its repository and branch, once its worktrees are listed.
  await expect
    .poll(() => stripTabs(window))
    .toEqual([{ id: newTab.id, title: `${path.basename(repo.path)} feature`, focused: true }]);

  // With that Tab there, the main worktree's row brings it forward and
  // switches it, and the new tab goes.
  expect(await clickMenu(electronApp, NEW_TAB)).toBe(true);
  welcome = await focusedNewTabPage(electronApp, 2);
  await welcome
    .locator(".changedOpen", { hasText: path.basename(repo.path) })
    .last()
    .click();
  await expect
    .poll(() => stripTabs(window))
    .toEqual([{ id: newTab.id, title: path.basename(repo.path), focused: true }]);

  const logged = await closeAndReadLog();
  expect(logged).toContain(`recent changes: opening ${linked}`);
  expect(logged).toContain(`recent changes: opening ${main}`);
  expect(logged).not.toContain("ERROR:");
});

test("the repositories in a scan directory are among the recent changes, not in Open Recent until one is opened from there (#765)", async () => {
  const origin = fixtureRepo();
  const [code, gone] = [path.join(scratch, "code"), path.join(scratch, "gone")];
  mkdirSync(path.join(code, "group"), { recursive: true });
  mkdirSync(gone);
  const cloneTo = (...to: string[]) => {
    const folder = path.resolve(code, ...to);
    execFileSync("git", ["clone", "--quiet", origin.path, folder], { env });
    return spelled(folder);
  };
  const [a, b, c] = [cloneTo("a"), cloneTo("b"), cloneTo("group", "c")];
  const electronApp = await launch();
  const window = await windowPage(electronApp);
  let welcome = await focusedNewTabPage(electronApp);
  const listed = async () => (await recentChanges(welcome)).map((row) => row.path).toSorted();
  const openRecentIds = () =>
    electronApp.evaluate(
      ({ Menu }, id) =>
        Menu.getApplicationMenu()
          ?.getMenuItemById(id)
          ?.submenu?.items.map((item) => item.id)
          .filter((one) => one?.startsWith(`${id}:`)),
      OPEN_RECENT
    );

  // Added: every repository in it, none of them opened.
  const add = welcome.getByRole("button", { name: "Add Scan Directory..." });
  await answerFolderDialog(electronApp, code);
  await add.click();
  await expect.poll(listed).toEqual([a, b, c].toSorted());
  expect(await folderDialogs(electronApp)).toEqual([
    expect.objectContaining({
      properties: expect.arrayContaining(["openDirectory", "multiSelections"])
    })
  ]);
  expect(await recentList(welcome)).toEqual([]);
  expect(await openRecentIds()).toEqual([]);

  // Another, gone since: marked, what it held with it, the first one's still
  // listed. Gone only once what it held is listed: its own row is there
  // before it is scanned, and a git still running in it holds the folder on
  // Windows.
  const inGone = cloneTo(gone, "e");
  await answerFolderDialog(electronApp, gone);
  await add.click();
  await expect(welcome.locator(".scanDirectory")).toHaveCount(2);
  await expect.poll(listed).toEqual([a, b, c, inGone].toSorted());
  rmSync(gone, { recursive: true });
  const rescan = welcome.getByRole("button", { name: "Rescan" });
  // Cloned since: there once asked for.
  const d = cloneTo("d");
  await rescan.click();
  await expect.poll(listed).toEqual([a, b, c, d].toSorted());
  await expect(welcome.locator(".scanUnreadable")).toHaveText(["Cannot be read"]);

  // Opened from there: on the recent list from then on, and still one row.
  await welcome.locator(`.changedOpen[data-path="${c}"]`).click();
  await firstGraphDrawn(await focusedTabPage(electronApp));
  await expect.poll(openRecentIds).toEqual([`${OPEN_RECENT}:${c}`]);
  welcome = await closeAllTabs(electronApp, window);
  await expect.poll(listed).toEqual([a, b, c, d].toSorted());
  expect((await recentList(welcome)).map((row) => row.path)).toEqual([c]);

  // Taken off: only what was opened stays.
  await welcome.locator(".scanRemove").first().click();
  await expect.poll(listed).toEqual([c]);
  await expect(welcome.locator(".scanDirectory")).toHaveCount(1);
  expect(await closeAndReadLog()).not.toContain("ERROR:");
});

/** A scan directory of this test's, with a clone of one repository at each of
 *  `names` in it, added in the new tab in front (#766). The minute between a
 *  folder's coming or going there and the rescan is two seconds, and the 20
 *  seconds between looks at the folders in it, on Windows, are four. */
async function withScanDirectory(...names: string[]) {
  const origin = fixtureRepo();
  const code = path.join(scratch, "code");
  // One the test has made a link already is left as it is.
  mkdirSync(code, { recursive: true });
  const cloneTo = (name: string) => {
    const folder = path.join(code, name);
    execFileSync("git", ["clone", "--quiet", origin.path, folder], { env });
    return spelled(folder);
  };
  const clones = names.map(cloneTo);
  const electronApp = await launch();
  await shortenWaits(electronApp, 60_000, 2000);
  await shortenWaits(electronApp, 20_000, 4000);
  const welcome = await focusedNewTabPage(electronApp);
  await answerFolderDialog(electronApp, code);
  await welcome.getByRole("button", { name: "Add Scan Directory..." }).click();
  await expect.poll(() => changedPaths(welcome)).toEqual(clones.toSorted());
  return { code, cloneTo, clones, electronApp, welcome };
}

/** The worktrees the recent changes list, by path. */
const changedPaths = async (welcome: Page) =>
  (await recentChanges(welcome)).map((row) => row.path).toSorted();

test("a repository cloned into, deleted from or moved in a scan directory is heard of with no one asking, and the watch keeps no one from renaming it (#766)", async () => {
  const { code, cloneTo, clones, welcome } = await withScanDirectory("a", "group/b");
  const [a, b] = clones;
  const listed = () => changedPaths(welcome);
  const RESCANNED = { timeout: 15_000 };

  const c = cloneTo("c");
  await expect.poll(listed, RESCANNED).toEqual([a, b, c].toSorted());
  // In a folder of the scan directory's.
  const d = cloneTo("group/d");
  await expect.poll(listed, RESCANNED).toEqual([a, b, c, d].toSorted());
  rmSync(path.join(code, "c"), { recursive: true });
  await expect.poll(listed, RESCANNED).toEqual([a, b, d].toSorted());

  // Renamed at the first try, on Windows too: the folder in it, then the
  // scan directory itself.
  renameSync(path.join(code, "group"), path.join(code, "moved"));
  const moved = [b, d].map((folder) => folder.replace("/group/", "/moved/"));
  await expect.poll(listed, RESCANNED).toEqual([a, ...moved].toSorted());
  renameSync(code, path.join(scratch, "elsewhere"));
  await welcome.getByRole("button", { name: "Rescan" }).click();
  await expect.poll(listed).toEqual([]);
  await expect(welcome.locator(".scanUnreadable")).toHaveCount(1);
  expect(await closeAndReadLog()).not.toContain("ERROR:");
});

test("where a scan directory that is a link leads since is watched once a rescan has followed it (#766)", async () => {
  test.skip(process.platform === "win32", "making a link there needs rights a user may not have");
  const [one, other] = [path.join(scratch, "one"), path.join(scratch, "other")];
  for (const folder of [one, other]) mkdirSync(folder);
  const link = path.join(scratch, "code");
  symlinkSync(one, link);
  const { cloneTo, welcome } = await withScanDirectory("a");

  // No watch is told of this.
  unlinkSync(link);
  symlinkSync(other, link);
  const b = cloneTo("b");
  await welcome.getByRole("button", { name: "Rescan" }).click();
  await expect.poll(() => changedPaths(welcome)).toEqual([b]);
  const c = cloneTo("c");
  await expect.poll(() => changedPaths(welcome), { timeout: 15_000 }).toEqual([b, c].toSorted());
  expect(await closeAndReadLog()).not.toContain("ERROR:");
});

test("what came to and went from a scan directory while no new tab showed is on, and off, the first list the next one is sent (#766)", async () => {
  const { code, cloneTo, clones, electronApp, welcome } = await withScanDirectory("a", "b");
  const [a, b] = clones;
  const window = await windowPage(electronApp);
  // `b` opened once, so on the recent list; then only `a`'s Tab is there.
  await welcome.locator(`.changedOpen[data-path="${b}"]`).click();
  await firstGraphDrawn(await focusedTabPage(electronApp));
  const between = await closeAllTabs(electronApp, window);
  await expect.poll(() => changedPaths(between)).toEqual([a, b].toSorted());
  await between.locator(`.changedOpen[data-path="${a}"]`).click();
  await firstGraphDrawn(await focusedTabPage(electronApp));

  await noteChangesSent(electronApp);
  const log = () => readFileSync(path.join(scratch, "userData", "logs", "main.log"), "utf8");
  const c = cloneTo("c");
  await expect.poll(log, { timeout: 15_000 }).toMatch(/recent changes: found: \S*\/code\/c$/m);
  rmSync(path.join(code, "b"), { recursive: true });
  await expect
    .poll(log, { timeout: 15_000 })
    .toMatch(/recent changes: no longer found: \S*\/code\/b$/m);
  expect(await changesSent(electronApp)).toEqual([]);

  // Two Tabs now. Not what the list comes to: what it is at once.
  expect(await clickMenu(electronApp, NEW_TAB)).toBe(true);
  const next = await focusedNewTabPage(electronApp, 2);
  await expect(next.locator("#welcome .changedOpen").first()).toBeVisible();
  const [first] = await changesSent(electronApp);
  expect(first?.toSorted()).toEqual([a, c].toSorted());
  expect(await closeAndReadLog()).not.toContain("ERROR:");
});

test("Initialize Repository makes a repository in the folder chosen and opens it", async () => {
  const folder = path.join(scratch, "new-project");
  mkdirSync(folder);
  const electronApp = await launch();
  const window = await windowPage(electronApp);
  const welcome = await focusedNewTabPage(electronApp);
  await answerFolderDialog(electronApp, folder);

  await welcome.getByRole("button", { name: "Initialize Repository..." }).click();

  await expect
    .poll(async () => (await stripTabs(window)).map(({ title }) => title))
    .toEqual(["new-project"]);
  expect(await folderDialogs(electronApp)).toEqual([
    { properties: ["openDirectory", "createDirectory"], buttonLabel: "Initialize" }
  ]);
  expect(existsSync(path.join(folder, ".git"))).toBe(true);
  const page = await focusedTabPage(electronApp);
  await expect(page.locator("#repoTitleName")).toHaveText("new-project");
  // A repository with no commit yet: nothing to list, nothing gone wrong.
  await expect(page.locator("#commitTable tr.commit")).toHaveCount(0);

  // With that Tab open, from the menu's entry (#396): a folder not there yet,
  // made in a new tab opened for it, which becomes its Tab (#501).
  const another = path.join(scratch, "another-project");
  await answerFolderDialog(electronApp, another);
  expect(await clickMenu(electronApp, INIT_REPOSITORY)).toBe(true);
  await expect
    .poll(async () => (await stripTabs(window)).map(({ title }) => title))
    .toEqual(["new-project", "another-project"]);

  const logged = await closeAndReadLog();
  expect(logged).toContain(`init: made a repository in ${spelled(folder)}`);
  expect(logged).toContain(`init: made a repository in ${spelled(another)}`);
  expect(logged).not.toContain("ERROR:");
});

test("Open Folder on a folder that is no repository offers to initialize it", async () => {
  const folder = path.join(scratch, "plain-folder");
  mkdirSync(folder);
  const electronApp = await launch();
  const window = await windowPage(electronApp);
  const welcome = await focusedNewTabPage(electronApp);
  await answerFolderDialog(electronApp, folder);
  // The first button: Initialize Repository.
  await answerMessageBoxes(electronApp);

  await welcome.getByRole("button", { name: "Open Folder..." }).click();

  await expect
    .poll(async () => (await stripTabs(window)).map(({ title }) => title))
    .toEqual(["plain-folder"]);
  expect(await messageBoxes(electronApp)).toEqual([
    expect.objectContaining({
      message: `Cannot open ${folder}: it is not a Git repository.`,
      buttons: ["Initialize Repository", "Cancel"]
    })
  ]);
  const logged = await closeAndReadLog();
  expect(logged).toContain(`open folder: cannot open ${folder} (notRepository)`);
  expect(logged).toContain(`init: made a repository in ${spelled(folder)}`);
  expect(logged).not.toContain("ERROR:");
});
