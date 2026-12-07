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
  firstGraphDrawn,
  focusedTabPage,
  GIT_PROMPT_BUDGET_MS,
  stripTabs,
  windowPage
} from "./tabPages";
import { startUnauthorizedRemote, type UnauthorizedRemote } from "./unauthorizedRemote";

// Clone Repository (#395), end to end: from the Welcome page's button or the
// menu, the URL typed in the Welcome page's host prompt overlay, the folder
// answered in place of the system's dialog (ADR-0032), core's clone run by
// the main process, its progress over the Welcome page, and the repository
// opened in a Tab. The network is local only: a `file://` bare repository,
// the 401 server of #392 for credentials asked through askpass, and a server
// that never answers for a clone to cancel.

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

/** Answer the Welcome page's URL prompt with `url`. */
async function typeUrl(window: Page, url: string): Promise<void> {
  const input = window.locator("#hostPromptInput");
  await expect(window.locator("#hostPrompt")).toBeVisible();
  await expect(input).toHaveAttribute("placeholder", "https://example.com/owner/repository.git");
  await expect(input).toBeFocused();
  await window.keyboard.type(url);
  await window.keyboard.press("Enter");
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

test("Clone Repository clones a file:// remote into the folder chosen and opens it in a Tab", async () => {
  const fixture = makeFixtureRepo(env);
  cleanUp.push(fixture.path);
  const remote = path.join(scratch, "project.git");
  execFileSync("git", ["clone", "--bare", "--template=", fixture.path, remote], {
    env,
    stdio: "pipe"
  });
  const parent = path.join(scratch, "clones");
  mkdirSync(parent);
  const url = pathToFileURL(remote).href;

  const electronApp = await launch();
  const window = await windowPage(electronApp);
  await answerFolderDialog(electronApp, parent);
  await window.getByRole("button", { name: "Clone Repository..." }).click();
  await typeUrl(window, url);

  // The repository, in a folder named after it, in a Tab of its own.
  const page = await focusedTabPage(electronApp);
  await firstGraphDrawn(page, fixture.commits.length);
  expect((await stripTabs(window)).map(({ title }) => title)).toEqual(["project"]);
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
  // With a Tab in front too (#461).
  expect(await menuEnabled(electronApp, CLONE_REPOSITORY)).toBe(true);

  const logged = await closeAndReadLog();
  expect(logged).toContain(`clone: ${url} into ${folder}`);
  expect(logged).toContain(`clone: cloned ${cloned}`);
  expect(logged).not.toContain("ERROR:");
});

test("a remote that asks for credentials asks on the Welcome page, and a clone it turns away leaves no folder", async () => {
  const remote: UnauthorizedRemote = await startUnauthorizedRemote();
  servers.push(remote);
  const host = new URL(remote.url).host;
  const parent = path.join(scratch, "clones");
  mkdirSync(parent);

  const electronApp = await launch();
  const window = await windowPage(electronApp);
  await answerFolderDialog(electronApp, parent);
  await answerMessageBoxes(electronApp);
  await window.getByRole("button", { name: "Clone Repository..." }).click();
  await typeUrl(window, remote.url);

  // The clone's progress is up, and git's askpass asks over it, on the
  // Welcome page: there is no Tab to ask in.
  const panel = window.locator("#clonePanel");
  await expect(panel).toBeVisible();
  await expect(panel.locator(".cloneTitle")).toHaveText(`Cloning ${remote.url}`);
  const input = window.locator("#hostPromptInput");
  // git's first question, its title drawn with its field (askpass).
  await expect(window.locator("#hostPromptTitle")).toHaveText(`GING: http://${host}`, {
    timeout: GIT_PROMPT_BUDGET_MS
  });
  // git's whole prompt, `Username for '<url>': ` (#445).
  await expect(input).toHaveAttribute("placeholder", /^Username for '/, {
    timeout: GIT_PROMPT_BUDGET_MS
  });
  await window.keyboard.type("alice");
  await window.keyboard.press("Enter");
  await expect(input).toHaveAttribute("placeholder", /^Password for '/, {
    timeout: GIT_PROMPT_BUDGET_MS
  });
  await expect(input).toHaveAttribute("type", "password");
  await window.keyboard.type("s3cret");
  await window.keyboard.press("Enter");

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
  await expect(window.locator("#tabStrip")).toBeHidden();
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

test("Cancel stops git, every process of it, and removes the folder it made; nothing opens over the clone meanwhile", async () => {
  const remote: StallingRemote = await startStallingRemote();
  servers.push(remote);
  const fixture = makeFixtureRepo(env);
  cleanUp.push(fixture.path);
  const parent = path.join(scratch, "clones");
  mkdirSync(parent);
  const folder = path.join(parent, "repo");

  const electronApp = await launch();
  const window = await windowPage(electronApp);
  await answerFolderDialog(electronApp, parent);
  // From the menu this time: with no Tab, its entry is enabled.
  expect(await menuEnabled(electronApp, CLONE_REPOSITORY)).toBe(true);
  await clickMenu(electronApp, CLONE_REPOSITORY);
  await typeUrl(window, remote.url);

  // git has reached the remote, made the folder, and waits on an answer
  // that never comes; one clone at a time meanwhile.
  const panel = window.locator("#clonePanel");
  await expect(panel).toBeVisible();
  await expect.poll(() => remote.requests()).toBeGreaterThan(0);
  expect(existsSync(folder)).toBe(true);
  await expect.poll(() => menuEnabled(electronApp, CLONE_REPOSITORY)).toBe(false);
  // Nothing that would open a Tab over the clone's panel is offered...
  expect(
    await Promise.all(
      ["ging.openFolder", "ging.initRepository"].map((id) => menuEnabled(electronApp, id))
    )
  ).toEqual([false, false]);
  // ...and a later launch naming a repository waits for the clone.
  await launchAgainWith(fixture.path);
  await expect(window.locator("#tabStrip")).toBeHidden();
  await expect(panel).toBeVisible();

  await panel.getByRole("button", { name: "Cancel" }).click();

  await expect(panel).toBeHidden();
  await expect.poll(() => existsSync(folder)).toBe(false);
  // Nothing of git's is left holding the remote's connection.
  await expect.poll(() => remote.connections()).toBe(0);
  // What the launch named opens once the clone is done.
  await expect
    .poll(async () => (await stripTabs(window)).map(({ title }) => title))
    .toEqual([path.basename(fixture.path)]);

  const logged = await closeAndReadLog();
  expect(logged).toContain("launch: a clone is under way, opening what was named once it is done");
  expect(logged).toContain("clone: cancelling");
  expect(logged).toContain("clone: cancelled");
  expect(logged).not.toContain("ERROR:");
});

/** How many views the window shows over its own page: the Tab in front's,
 *  or none while the Welcome page is in front (#461). */
function viewsInWindow(electronApp: ElectronApplication): Promise<number> {
  return electronApp.evaluate(
    ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.length
  );
}

/** Note, from now on, which page the app last handed the keyboard to
 *  (`WebContents.focus()`). Playwright types over CDP, which reaches a page
 *  whether it has the keyboard or not, and the test's windows never take it
 *  from the user (quietWindows.js), so `isFocused()` says nothing: the call
 *  itself is what is read. */
function noteKeyboard(electronApp: ElectronApplication): Promise<void> {
  return electronApp.evaluate(({ webContents }) => {
    const proto = Object.getPrototypeOf(webContents.getAllWebContents()[0]) as {
      focus(this: { id: number }): void;
    };
    const focus = proto.focus;
    const noted = globalThis as { gingKeyboardTo?: number };
    proto.focus = function (this: { id: number }) {
      noted.gingKeyboardTo = this.id;
      return focus.call(this);
    };
  });
}

/** The window's own page was the last handed the keyboard (`noteKeyboard`). */
function keyboardInWindowPage(electronApp: ElectronApplication): Promise<boolean> {
  return electronApp.evaluate(
    ({ BrowserWindow }) =>
      (globalThis as { gingKeyboardTo?: number }).gingKeyboardTo ===
      BrowserWindow.getAllWindows()[0].webContents.id
  );
}

test("with a Tab open, Clone Repository brings the Welcome page forward and opens the clone in a Tab after it", async () => {
  const fixture = makeFixtureRepo(env);
  cleanUp.push(fixture.path);
  const remote = path.join(scratch, "project.git");
  execFileSync("git", ["clone", "--bare", "--template=", fixture.path, remote], {
    env,
    stdio: "pipe"
  });
  const parent = path.join(scratch, "clones");
  mkdirSync(parent);
  const url = pathToFileURL(remote).href;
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
  // The keyboard goes from the Tab to the Welcome page brought forward.
  await expect.poll(() => keyboardInWindowPage(electronApp)).toBe(true);

  // The URL is asked on the Welcome page, in front — its own entries drawn
  // under the prompt: no Tab focused, no view over it.
  await expect(window.locator("#hostPrompt")).toBeVisible();
  await expect(window.locator("#welcome .welcomeActions")).toBeVisible();
  expect(await viewsInWindow(electronApp)).toBe(0);
  expect((await stripTabs(window)).map(({ focused }) => focused)).toEqual([false]);
  await typeUrl(window, url);

  // The clone in a Tab of its own after the one that was open, focused.
  await expect
    .poll(async () => (await stripTabs(window)).map(({ title, focused }) => [title, focused]))
    .toEqual([
      [opened, false],
      ["project", true]
    ]);
  const page = await focusedTabPage(electronApp, 2);
  await firstGraphDrawn(page, fixture.commits.length);
  expect(await viewsInWindow(electronApp)).toBe(1);

  const logged = await closeAndReadLog();
  expect(logged).toContain("clone: cloned");
  expect(logged).not.toContain("ERROR:");
});

test("with a Tab in front, a credential the clone needs brings the Welcome page forward to ask it", async () => {
  const fixture = makeFixtureRepo(env);
  cleanUp.push(fixture.path);
  // Held: git waits on its first request until the user has gone back to
  // the Tab.
  const remote: UnauthorizedRemote = await startUnauthorizedRemote({ hold: true });
  servers.push(remote);
  const parent = path.join(scratch, "clones");
  mkdirSync(parent);
  const opened = path.basename(fixture.path);

  const electronApp = await launch();
  const window = await windowPage(electronApp);
  await launchAgainWith(fixture.path);
  await expect
    .poll(async () => (await stripTabs(window)).map(({ focused }) => focused))
    .toEqual([true]);
  await answerFolderDialog(electronApp, parent);
  await answerMessageBoxes(electronApp);
  expect(await menuEnabled(electronApp, CLONE_REPOSITORY)).toBe(true);
  await clickMenu(electronApp, CLONE_REPOSITORY);
  await typeUrl(window, remote.url);

  // The clone's entry on the strip, after the Tab, with no close button.
  const cloneTab = window.locator("#tabStrip .cloneTab");
  await expect(cloneTab).toHaveText(`Cloning ${remote.url}`);
  await expect(cloneTab.locator(".tabClose")).toHaveCount(0);
  const tab = window.locator("#tabStrip .tab[data-tab-id]");
  const panel = window.locator("#clonePanel");

  // Clicking the Tab brings it forward; the clone goes on, its entry stays.
  await tab.click();
  await expect.poll(() => viewsInWindow(electronApp)).toBe(1);
  await expect(cloneTab).toBeVisible();
  await expect(cloneTab).not.toHaveClass(/focused/);
  // Clicking the clone's entry brings the Welcome page and its panel back.
  await cloneTab.click();
  await expect.poll(() => viewsInWindow(electronApp)).toBe(0);
  await expect(panel).toBeVisible();
  await expect(window.locator("#tabStrip .tab[data-tab-id].focused")).toHaveCount(0);
  // Back to the Tab, and only then does git get its 401.
  await tab.click();
  await expect.poll(() => viewsInWindow(electronApp)).toBe(1);
  remote.release();

  // The Username prompt, git's whole prompt (#445), brings the Welcome page
  // forward over the Tab.
  const input = window.locator("#hostPromptInput");
  await expect(input).toHaveAttribute("placeholder", /^Username for '/, {
    timeout: GIT_PROMPT_BUDGET_MS
  });
  await expect(window.locator("#hostPrompt")).toBeVisible();
  await expect(panel).toBeVisible();
  await expect.poll(() => viewsInWindow(electronApp)).toBe(0);
  await expect(cloneTab).toHaveClass(/focused/);
  await expect(window.locator("#tabStrip .tab[data-tab-id].focused")).toHaveCount(0);
  await window.keyboard.type("alice");
  await window.keyboard.press("Enter");
  await expect(input).toHaveAttribute("placeholder", /^Password for '/, {
    timeout: GIT_PROMPT_BUDGET_MS
  });
  await window.keyboard.type("s3cret");
  await window.keyboard.press("Enter");

  // Turned away, nothing opens, and the Tab is in front again.
  await expect.poll(() => messageBoxes(electronApp)).toHaveLength(1);
  await expect(cloneTab).toHaveCount(0);
  await expect
    .poll(async () => (await stripTabs(window)).map(({ title, focused }) => [title, focused]))
    .toEqual([[opened, true]]);
  expect(await viewsInWindow(electronApp)).toBe(1);
  expect(existsSync(path.join(parent, "repo"))).toBe(false);

  const logged = await closeAndReadLog();
  expect(logged).toContain("clone: did not clone");
  expect(logged).not.toContain("ERROR:");
});
