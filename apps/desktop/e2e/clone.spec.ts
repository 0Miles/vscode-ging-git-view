import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { type ElectronApplication, expect, type Page, test } from "@playwright/test";

import { isolatedGitEnv, makeFixtureRepo } from "./fixtureRepo";
import { APP_DIR, ELECTRON, launchApp } from "./launch";
import {
  answerFolderDialog,
  answerMessageBoxes,
  clickMenu,
  folderDialogs,
  menuEnabled,
  messageBoxes
} from "./mainProcess";
import { startStallingRemote, type StallingRemote } from "./stallingRemote";
import {
  FIRST_GRAPH_BUDGET_MS,
  firstGraphDrawn,
  focusedNewTabPage,
  focusedTabPage,
  GIT_PROMPT_BUDGET_MS,
  keyboardInTab,
  newTabPage,
  noteKeyboard,
  stripTabs,
  tabPage,
  windowPage
} from "./tabPages";
import { startUnauthorizedRemote, type UnauthorizedRemote } from "./unauthorizedRemote";

// Clone Repository (#395), end to end: from a new tab's Welcome page (#501)
// or the menu, the URL typed in that page's host prompt overlay, the folder
// answered in place of the system's dialog (ADR-0032), core's clone run by
// the main process, its progress over the new tab's Welcome page, and the
// repository opened in the new tab's place. The clone is the new tab's: it
// goes on behind other Tabs, which mark the new tab when it asks. The network
// is local only: a `file://` bare repository, the 401 server of #392 for
// credentials asked through askpass, and a server that never answers for a
// clone to cancel.

const CLONE_REPOSITORY = "ging.cloneRepository";

let scratch: string;
let env: NodeJS.ProcessEnv;
let app: ElectronApplication | null = null;
let cleanUp: string[] = [];
let servers: { close(): Promise<void> }[] = [];

async function launch(): Promise<ElectronApplication> {
  app = await launchApp(
    ["--lang=en-US", APP_DIR, `--user-data-dir=${path.join(scratch, "userData")}`],
    env
  );
  return app;
}

/** Launch the app again while it runs, naming `repo`: the second instance
 *  hands its command line to the first and exits (#386). */
async function launchAgainWith(repo: string): Promise<void> {
  const sandbox = process.platform === "linux" ? ["--no-sandbox"] : [];
  const second = spawn(
    ELECTRON,
    [
      ...sandbox,
      "--lang=en-US",
      APP_DIR,
      `--user-data-dir=${path.join(scratch, "userData")}`,
      "--repo",
      repo
    ],
    { env, stdio: "ignore" }
  );
  expect(await new Promise((resolve) => second.on("exit", resolve))).toBe(0);
}

/** Close the app, once it has written its log out, and read the log. */
async function closeAndReadLog(): Promise<string> {
  await app?.close();
  app = null;
  return readFileSync(path.join(scratch, "userData", "logs", "main.log"), "utf8");
}

/** Answer a new tab's URL prompt with `url`. */
async function typeUrl(welcome: Page, url: string): Promise<void> {
  const input = welcome.locator("#hostPromptInput");
  await expect(welcome.locator("#hostPrompt")).toBeVisible();
  await expect(input).toHaveAttribute("placeholder", "https://example.com/owner/repository.git");
  await expect(input).toBeFocused();
  await welcome.keyboard.type(url);
  await welcome.keyboard.press("Enter");
}

/** A bare `file://` remote of a fixture repository, and the folder to clone
 *  it into. */
function fileRemote() {
  const fixture = makeFixtureRepo(env);
  cleanUp.push(fixture.path);
  const remote = path.join(scratch, "project.git");
  execFileSync("git", ["clone", "--bare", "--template=", fixture.path, remote], {
    env,
    stdio: "pipe"
  });
  const parent = path.join(scratch, "clones");
  mkdirSync(parent);
  return { fixture, url: pathToFileURL(remote).href, parent };
}

/** How many views the window shows over its own page: the Tab in front's. */
function viewsInWindow(electronApp: ElectronApplication): Promise<number> {
  return electronApp.evaluate(
    ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.length
  );
}

test.beforeEach(() => {
  scratch = mkdtempSync(path.join(os.tmpdir(), "ging-e2e-"));
  // No system config, an empty global one, and never the terminal: no
  // credential helper answers in the user's place, so git asks (ADR-0032).
  env = isolatedGitEnv(path.join(scratch, "home"));
  cleanUp = [];
  servers = [];
});

test.afterEach(async () => {
  await app?.close();
  app = null;
  await Promise.all(servers.map((server) => server.close()));
  [scratch, ...cleanUp].forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

test("Clone Repository clones a file:// remote into the folder chosen, the new tab it was asked in becoming its Tab", async () => {
  const { fixture, url, parent } = fileRemote();

  const electronApp = await launch();
  const window = await windowPage(electronApp);
  const welcome = await focusedNewTabPage(electronApp);
  const [newTab] = await stripTabs(window);
  await answerFolderDialog(electronApp, parent);
  await welcome.getByRole("button", { name: "Clone Repository..." }).click();
  await typeUrl(welcome, url);

  // The repository, in a folder named after it, in the new tab's place.
  const page = await focusedTabPage(electronApp);
  await firstGraphDrawn(page, fixture.commits.length);
  expect(await stripTabs(window)).toEqual([{ id: newTab.id, title: "project", focused: true }]);
  const folder = path.join(parent, "project");
  const cloned = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: folder, env })
    .toString()
    .trim();
  expect(await folderDialogs(electronApp)).toEqual([
    { properties: ["openDirectory", "createDirectory"], buttonLabel: "Clone Here" }
  ]);
  // Opened as Open Folder opens one: first in Open Recent.
  await expect
    .poll(() =>
      electronApp.evaluate(({ Menu }) =>
        Menu.getApplicationMenu()
          ?.getMenuItemById("ging.openRecent")
          ?.submenu?.items.map((item) => item.id)
      )
    )
    .toEqual([`ging.openRecent:${cloned}`]);
  expect(await menuEnabled(electronApp, CLONE_REPOSITORY)).toBe(true);

  const logged = await closeAndReadLog();
  expect(logged).toContain(`clone: ${url} into ${folder}`);
  expect(logged).toContain(`clone: cloned ${cloned}`);
  expect(logged).not.toContain("ERROR:");
});

test("a remote that asks for credentials asks in the new tab, and a clone it turns away leaves no folder", async () => {
  const remote: UnauthorizedRemote = await startUnauthorizedRemote();
  servers.push(remote);
  const host = new URL(remote.url).host;
  const parent = path.join(scratch, "clones");
  mkdirSync(parent);

  const electronApp = await launch();
  const window = await windowPage(electronApp);
  const welcome = await focusedNewTabPage(electronApp);
  await answerFolderDialog(electronApp, parent);
  await answerMessageBoxes(electronApp);
  await welcome.getByRole("button", { name: "Clone Repository..." }).click();
  await typeUrl(welcome, remote.url);

  // The clone's progress is up, and git's askpass asks over it, in the new
  // tab it was started in.
  const panel = welcome.locator("#clonePanel");
  await expect(panel).toBeVisible();
  await expect(panel.locator(".cloneTitle")).toHaveText(`Cloning ${remote.url}`);
  const input = welcome.locator("#hostPromptInput");
  // git's first question, its title drawn with its field (askpass).
  await expect(welcome.locator("#hostPromptTitle")).toHaveText(`GING: http://${host}`, {
    timeout: GIT_PROMPT_BUDGET_MS
  });
  // git's whole prompt, `Username for '<url>': ` (#445).
  await expect(input).toHaveAttribute("placeholder", /^Username for '/, {
    timeout: GIT_PROMPT_BUDGET_MS
  });
  await welcome.keyboard.type("alice");
  await welcome.keyboard.press("Enter");
  await expect(input).toHaveAttribute("placeholder", /^Password for '/, {
    timeout: GIT_PROMPT_BUDGET_MS
  });
  await expect(input).toHaveAttribute("type", "password");
  await welcome.keyboard.type("s3cret");
  await welcome.keyboard.press("Enter");

  // Turned away again, git gives up: said in a box over the window, in the
  // app's words before git's own, which are git's business.
  await expect
    .poll(() => messageBoxes(electronApp))
    .toEqual([
      expect.objectContaining({
        type: "error",
        message: expect.stringMatching(/^Unable to Clone Repository: \S/)
      })
    ]);
  await expect(panel).toBeHidden();
  expect(existsSync(path.join(parent, "repo"))).toBe(false);
  // The new tab stays, empty again.
  expect((await stripTabs(window)).map(({ title }) => title)).toEqual(["New Tab"]);
  const retries = remote.requests.filter(
    (request) => request.url.includes("/info/refs") && request.authorization !== undefined
  );
  expect(retries.length).toBeGreaterThanOrEqual(1);
  expect(new Set(retries.map((request) => request.authorization))).toEqual(
    new Set([`Basic ${Buffer.from("alice:s3cret").toString("base64")}`])
  );

  const logged = await closeAndReadLog();
  expect(logged).toContain("clone: did not clone");
  expect(logged).not.toContain("ERROR:");
});

test("Cancel stops git, every process of it, and removes the folder it made; meanwhile other new tabs and Tabs open beside it", async () => {
  const remote: StallingRemote = await startStallingRemote();
  servers.push(remote);
  const fixture = makeFixtureRepo(env);
  cleanUp.push(fixture.path);
  const parent = path.join(scratch, "clones");
  mkdirSync(parent);
  const folder = path.join(parent, "repo");

  const electronApp = await launch();
  const window = await windowPage(electronApp);
  const cloning = await focusedNewTabPage(electronApp);
  const [first] = await stripTabs(window);
  await answerFolderDialog(electronApp, parent);
  // From the menu this time: the empty new tab in front is where it runs.
  expect(await menuEnabled(electronApp, CLONE_REPOSITORY)).toBe(true);
  await clickMenu(electronApp, CLONE_REPOSITORY);
  await typeUrl(cloning, remote.url);

  // git has reached the remote, made the folder, and waits on an answer
  // that never comes.
  const panel = cloning.locator("#clonePanel");
  await expect(panel).toBeVisible();
  await expect.poll(() => remote.requests()).toBeGreaterThan(0);
  expect(existsSync(folder)).toBe(true);

  // The menu's Clone again: that new tab is busy, so another opens for it,
  // with a view and a Welcome page of its own.
  await clickMenu(electronApp, CLONE_REPOSITORY);
  const second = await focusedNewTabPage(electronApp, 2);
  const [, secondTab] = await stripTabs(window);
  expect(secondTab.id).not.toBe(first.id);
  await expect(second.locator("#hostPrompt")).toBeVisible();
  await expect(second.locator("#clonePanel")).toBeHidden();
  await expect(second.locator(".welcomeActions")).toBeVisible();
  expect(await newTabPage(electronApp, first.id)).toBe(cloning);
  // Not this time: the prompt dismissed, the new tab opened for it goes and
  // the clone's comes back to the front (#588).
  await second.keyboard.press("Escape");
  await expect
    .poll(async () => (await stripTabs(window)).map(({ id, focused }) => [id, focused]))
    .toEqual([[first.id, true]]);

  // New Tab: an empty new tab beside the clone.
  expect(await clickMenu(electronApp, "ging.newTab")).toBe(true);
  await focusedNewTabPage(electronApp, 2);
  const [, emptyTab] = await stripTabs(window);
  expect(emptyTab.id).not.toBe(first.id);

  // A later launch naming a repository: it takes the empty new tab's place,
  // beside the clone, which goes on.
  await launchAgainWith(fixture.path);
  await expect
    .poll(async () => (await stripTabs(window)).map(({ title, focused }) => [title, focused]))
    .toEqual([
      ["New Tab", false],
      [path.basename(fixture.path), true]
    ]);
  expect((await stripTabs(window))[1].id).toBe(emptyTab.id);

  // Back to the clone's new tab, to cancel it.
  await window.locator(`#tabStrip .tab[data-tab-id="${first.id}"]`).click();
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Cancel" }).click();

  await expect(panel).toBeHidden();
  await expect.poll(() => existsSync(folder)).toBe(false);
  // Nothing of git's is left holding the remote's connection.
  await expect.poll(() => remote.connections()).toBe(0);
  expect((await stripTabs(window)).map(({ title }) => title)).toEqual([
    "New Tab",
    path.basename(fixture.path)
  ]);

  const logged = await closeAndReadLog();
  expect(logged).toContain("clone: cancelling");
  expect(logged).toContain("clone: cancelled");
  expect(logged).not.toContain("ERROR:");
});

test("closing a new tab with a clone running asks first, then cancels it and removes the folder it made (#589)", async () => {
  const remote: StallingRemote = await startStallingRemote();
  servers.push(remote);
  const parent = path.join(scratch, "clones");
  mkdirSync(parent);
  const folder = path.join(parent, "repo");

  const electronApp = await launch();
  const window = await windowPage(electronApp);
  const welcome = await focusedNewTabPage(electronApp);
  const [cloning] = await stripTabs(window);
  await answerFolderDialog(electronApp, parent);
  await welcome.getByRole("button", { name: "Clone Repository..." }).click();
  await typeUrl(welcome, remote.url);
  await expect(welcome.locator("#clonePanel")).toBeVisible();
  await expect.poll(() => existsSync(folder)).toBe(true);
  // Kept the first time, closed the second.
  await answerMessageBoxes(electronApp, [1, 0]);
  const tab = window.locator(`#tabStrip .tab[data-tab-id="${cloning.id}"]`);

  await tab.locator(".tabClose").click();

  const question = {
    type: "warning",
    message: "Cancel the clone and delete its folder?",
    detail: `Closing this tab stops cloning ${remote.url} and deletes ${folder}.`,
    buttons: ["Cancel Clone and Close Tab", "Keep Cloning"],
    defaultId: 1,
    cancelId: 1
  };
  await expect.poll(() => messageBoxes(electronApp)).toEqual([question]);
  // Kept, and its clone going on.
  await expect(welcome.locator("#clonePanel")).toBeVisible();
  expect((await stripTabs(window)).map(({ id }) => id)).toEqual([cloning.id]);
  expect(existsSync(folder)).toBe(true);

  // A middle click asks the same.
  await tab.click({ button: "middle" });
  await expect.poll(() => messageBoxes(electronApp)).toEqual([question, question]);

  // Another new tab in its place, and the clone gone with the one it was in.
  await expect
    .poll(async () => (await stripTabs(window)).map(({ id, title }) => [id === cloning.id, title]))
    .toEqual([[false, "New Tab"]]);
  await expect.poll(() => existsSync(folder)).toBe(false);
  await expect.poll(() => remote.connections()).toBe(0);

  const logged = await closeAndReadLog();
  expect(logged).toContain("clone: cancelled");
  expect(logged).not.toContain("ERROR:");
});

test("with a Tab open, Clone Repository opens a new tab for it, which becomes the clone's Tab (#461)", async () => {
  const { fixture, url, parent } = fileRemote();
  const opened = path.basename(fixture.path);

  const electronApp = await launch();
  const window = await windowPage(electronApp);
  await launchAgainWith(fixture.path);
  await expect
    .poll(async () => (await stripTabs(window)).map(({ title, focused }) => [title, focused]))
    .toEqual([[opened, true]]);
  await answerFolderDialog(electronApp, parent);
  expect(await menuEnabled(electronApp, CLONE_REPOSITORY)).toBe(true);
  await noteKeyboard(electronApp);
  await clickMenu(electronApp, CLONE_REPOSITORY);

  // The URL is asked in a new tab opened after the Tab, in front, its own
  // entries drawn under the prompt; the keyboard goes there with it.
  const welcome = await focusedNewTabPage(electronApp, 2);
  const [, newTab] = await stripTabs(window);
  expect(newTab).toMatchObject({ title: "New Tab", focused: true });
  await expect.poll(() => keyboardInTab(electronApp, newTab.id)).toBe(true);
  await expect(welcome.locator("#hostPrompt")).toBeVisible();
  await expect(welcome.locator("#welcome .welcomeActions")).toBeVisible();
  expect(await viewsInWindow(electronApp)).toBe(1);
  await typeUrl(welcome, url);

  // The clone in the new tab's place, after the one that was open, focused:
  // its Tab coming is the start of its first graph (#633).
  await expect
    .poll(async () => (await stripTabs(window)).map(({ title, focused }) => [title, focused]), {
      timeout: FIRST_GRAPH_BUDGET_MS
    })
    .toEqual([
      [opened, false],
      ["project", true]
    ]);
  expect((await stripTabs(window))[1].id).toBe(newTab.id);
  const page = await tabPage(electronApp, newTab.id);
  await firstGraphDrawn(page, fixture.commits.length);
  expect(await viewsInWindow(electronApp)).toBe(1);

  const logged = await closeAndReadLog();
  expect(logged).toContain("clone: cloned");
  expect(logged).not.toContain("ERROR:");
});

test("with another Tab in front, the clone goes on in its new tab, marked on the strip while it asks, and asks there once focused", async () => {
  const fixture = makeFixtureRepo(env);
  cleanUp.push(fixture.path);
  // Held: git waits on its first request until the user has gone to the
  // other Tab.
  const remote: UnauthorizedRemote = await startUnauthorizedRemote({ hold: true });
  servers.push(remote);
  const parent = path.join(scratch, "clones");
  mkdirSync(parent);
  const opened = path.basename(fixture.path);

  const electronApp = await launch();
  const window = await windowPage(electronApp);
  await launchAgainWith(fixture.path);
  // The repository's Tab, in place of the new tab the window started on —
  // not that new tab, which a Clone started in it would keep (#501).
  await expect
    .poll(async () => (await stripTabs(window)).map(({ title, focused }) => [title, focused]))
    .toEqual([[opened, true]]);
  await answerFolderDialog(electronApp, parent);
  await answerMessageBoxes(electronApp);
  await clickMenu(electronApp, CLONE_REPOSITORY);
  const welcome = await focusedNewTabPage(electronApp, 2);
  const [repoTab, newTab] = await stripTabs(window);
  await typeUrl(welcome, remote.url);
  const panel = welcome.locator("#clonePanel");
  await expect(panel).toBeVisible();

  // The other Tab brought forward; the clone goes on behind it.
  const repoEntry = window.locator(`#tabStrip .tab[data-tab-id="${repoTab.id}"]`);
  const newEntry = window.locator(`#tabStrip .tab[data-tab-id="${newTab.id}"]`);
  await repoEntry.click();
  await expect(repoEntry).toHaveClass(/focused/);
  await expect(newEntry.locator(".tabAsking")).toHaveCount(0);
  remote.release();

  // git's Username prompt (#445), asked in the new tab behind: the strip
  // marks it, and the Tab in front stays in front. The mark is the first
  // sign of git's question.
  await expect(newEntry.locator(".tabAsking")).toHaveCount(1, { timeout: GIT_PROMPT_BUDGET_MS });
  await expect(repoEntry).toHaveClass(/focused/);
  expect(await viewsInWindow(electronApp)).toBe(1);
  const input = welcome.locator("#hostPromptInput");
  await expect(input).toHaveAttribute("placeholder", /^Username for '/, {
    timeout: GIT_PROMPT_BUDGET_MS
  });

  // Focusing the new tab shows the question, over its clone.
  await newEntry.click();
  await expect(newEntry).toHaveClass(/focused/);
  await expect(newEntry.locator(".tabAsking")).toHaveCount(0);
  await expect(welcome.locator("#hostPrompt")).toBeVisible();
  await expect(panel).toBeVisible();
  await welcome.keyboard.type("alice");
  await welcome.keyboard.press("Enter");
  await expect(input).toHaveAttribute("placeholder", /^Password for '/, {
    timeout: GIT_PROMPT_BUDGET_MS
  });
  await welcome.keyboard.type("s3cret");
  await welcome.keyboard.press("Enter");

  // Turned away, nothing opens: the new tab stays, empty again.
  await expect.poll(() => messageBoxes(electronApp)).toHaveLength(1);
  await expect(panel).toBeHidden();
  expect((await stripTabs(window)).map(({ title, focused }) => [title, focused])).toEqual([
    [opened, false],
    ["New Tab", true]
  ]);
  expect(existsSync(path.join(parent, "repo"))).toBe(false);

  const logged = await closeAndReadLog();
  expect(logged).toContain("clone: did not clone");
  expect(logged).not.toContain("ERROR:");
});
