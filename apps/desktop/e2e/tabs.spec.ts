import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import os from "node:os";
import path from "node:path";

import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";

import { TAB_STRIP_HEIGHT } from "@ging/webview/desktop/window/protocol";

import { type FixtureRepo, isolatedGitEnv, makeFixtureRepo } from "./fixtureRepo";
import { APP_DIR, ELECTRON, launchApp } from "./launch";
import { answerMessageBoxes, clickMenu, menuEnabled, pressAsKeyboard } from "./mainProcess";
import {
  expectOnlyNewTab,
  firstGraphDrawn,
  focusedNewTabPage,
  focusedTabPage,
  GIT_PROMPT_BUDGET_MS,
  stripTabs,
  tabPage,
  windowPage
} from "./tabPages";

// The desktop window's Tabs (#393): a repository per Tab, at most one Tab per
// repository, the list kept across restarts, and each Tab's prompts asked in
// its own page. Read through the pages, Electron's own API and the app's log
// (ADR-0032).

const FETCH_REMOTE = "ging.fetchRemote";

let scratch: string;
let env: NodeJS.ProcessEnv;
let app: ElectronApplication | null = null;
let cleanUp: string[] = [];

/** The arguments a launch of this app gives Electron, after its own switches:
 *  English, and this test's user data folder, so a later launch is a restart
 *  or a second instance of the same app. */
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
  // Playwright adds --no-sandbox to the launch it makes on Linux; this one
  // needs it the same way (ADR-0032).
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

/** A fixture repository for this test, removed after it. */
function fixtureRepo(): FixtureRepo {
  const repo = makeFixtureRepo(env);
  cleanUp.push(repo.path);
  return repo;
}

/** `repo`'s path as git spells it — forward slashes on Windows too — which
 *  is how the app knows every repository (`repoToOpen`). */
function spelled(repo: FixtureRepo): string {
  return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: repo.path, env })
    .toString()
    .trim();
}

/**
 * Delete `dir` as a user would while the app has it open. On Windows a folder
 * that a running process has as its working directory cannot be removed: the
 * last `rmdir` fails with `EBUSY` until that process ends, and the app's page
 * goes on running git in the folder after its first graph (#709; the same
 * Windows rule as packages/core/tests/helpers.ts's `rmrf`). Only that error,
 * only on Windows, is waited out — as a user deleting in Explorer tries again —
 * and only while the app lets the git end: one that holds the folder for good
 * still fails the test. Any other error fails it at once.
 */
async function removeOnceUnlocked(dir: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      const busy = process.platform === "win32" && (err as NodeJS.ErrnoException).code === "EBUSY";
      if (!busy || Date.now() > deadline) throw err;
      // eslint-disable-next-line no-await-in-loop -- each try waits on the one before
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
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

test("two repositories open in two Tabs, and opening the first again focuses its Tab", async () => {
  const [first, second] = [fixtureRepo(), fixtureRepo()];
  const electronApp = await launch("--repo", first.path);
  const window = await windowPage(electronApp);
  const firstPage = await focusedTabPage(electronApp);
  await expect(firstPage.locator("#repoTitleName")).toHaveText(path.basename(first.path));

  await launchAgain("--repo", second.path);
  const secondPage = await focusedTabPage(electronApp, 2);
  await expect(secondPage.locator("#repoTitleName")).toHaveText(path.basename(second.path));
  await firstGraphDrawn(secondPage, second.commits.length);
  const [firstTab, secondTab] = await stripTabs(window);
  expect([firstTab, secondTab]).toEqual([
    { id: firstTab.id, title: path.basename(first.path), focused: false },
    { id: secondTab.id, title: path.basename(second.path), focused: true }
  ]);

  // The first again, named by a folder inside it: no third Tab, its own in front.
  const inside = path.join(first.path, "sub");
  mkdirSync(inside);
  await launchAgain("--repo", inside);
  await expect
    .poll(() => stripTabs(window))
    .toEqual([
      { ...firstTab, focused: true },
      { ...secondTab, focused: false }
    ]);
  expect(await focusedTabPage(electronApp, 2)).toBe(firstPage);
  // Its view alone in the window, below the strip; the other one out of it.
  // (Not read from `document.visibilityState`: under Playwright, a page whose
  // view is out of the window still answers "visible".)
  const inWindow = () =>
    electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].contentView.children.map((view) => ({
        url: (view as Electron.WebContentsView).webContents.getURL(),
        top: view.getBounds().y
      }))
    );
  expect(await inWindow()).toEqual([{ url: firstPage.url(), top: TAB_STRIP_HEIGHT }]);
  expect(secondPage.url()).not.toBe(firstPage.url());

  const logged = await closeAndReadLog();
  expect(logged).not.toContain("ERROR:");
});

// Hidden here through Electron: closing the window hides it on macOS alone, with
// the menu bar icon on (`closeAction`, mainWindowHiding.test.ts).
test("a later launch shows the window when it is hidden, its repository in a Tab (#752)", async () => {
  const repo = fixtureRepo();
  const electronApp = await launch();
  await focusedNewTabPage(electronApp);
  const visible = () =>
    electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible());
  await expect.poll(visible).toBe(true);
  await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
  await expect.poll(visible).toBe(false);

  await launchAgain("--repo", repo.path);

  await expect.poll(visible).toBe(true);
  const page = await focusedTabPage(electronApp);
  await expect(page.locator("#repoTitleName")).toHaveText(path.basename(repo.path));
});

test("Ctrl+Tab and Ctrl+PageDown go to the next Tab, Ctrl+Shift+Tab and Ctrl+PageUp to the previous, a new tab among them, round the ends, from a Tab's page or the strip (ruling 598-1)", async () => {
  const [first, second] = [fixtureRepo(), fixtureRepo()];
  const electronApp = await launch("--repo", first.path);
  await focusedTabPage(electronApp);
  await launchAgain("--repo", second.path);
  const window = await windowPage(electronApp);
  await focusedTabPage(electronApp, 2);
  await window.getByRole("button", { name: "New Tab" }).click();
  const fresh = await focusedNewTabPage(electronApp, 3);
  const [one, two, three] = (await stripTabs(window)).map(({ id }) => id);
  /** The strip, once the Tab `id` is the one in front. */
  const inFront = (id: number) =>
    expect.poll(async () => (await stripTabs(window)).find(({ focused }) => focused)?.id).toBe(id);

  const press = (page: Page, key: string, ...modifiers: ("control" | "shift" | "meta")[]) =>
    pressAsKeyboard(electronApp, page, key, modifiers);

  // Control on macOS too, as everywhere: on a new tab's page, from the last
  // Tab round to the first.
  await press(fresh, "Tab", "control");
  await inFront(one);
  // On a graph's page, which takes PageDown for itself.
  await press(await tabPage(electronApp, one), "PageDown", "control");
  await inFront(two);
  // On the strip, back, and from the first round to the last.
  await press(window, "Tab", "control", "shift");
  await inFront(one);
  await press(window, "PageUp", "control");
  await inFront(three);
  // Command is not Control, nor is Tab alone.
  await press(fresh, "Tab", "meta");
  await press(fresh, "PageDown", "meta");
  await press(fresh, "Tab");
  // None of them moved it: the next press is the one that does.
  await press(fresh, "Tab", "control");
  await inFront(one);

  // The Window menu's entries, as Ctrl+PageDown and Ctrl+PageUp press them.
  expect(await clickMenu(electronApp, "ging.nextTab")).toBe(true);
  await inFront(two);
  expect(await clickMenu(electronApp, "ging.previousTab")).toBe(true);
  await inFront(one);
  expect(await closeAndReadLog()).not.toContain("ERROR:");
});

test("the Tabs come back after a restart, in order, the focused one in front", async () => {
  const [first, second] = [fixtureRepo(), fixtureRepo()];
  let electronApp = await launch("--repo", first.path);
  await focusedTabPage(electronApp);
  await launchAgain("--repo", second.path);
  let window = await windowPage(electronApp);
  await expect(window.locator("#tabStrip .tab")).toHaveCount(2);

  // Brought forward from the strip, as a user would.
  await window.locator("#tabStrip .tab", { hasText: path.basename(first.path) }).click();
  await expect(window.locator("#tabStrip .tab.focused")).toHaveText(path.basename(first.path));
  await closeAndReadLog();

  electronApp = await launch();
  window = await windowPage(electronApp);
  await expect
    .poll(async () => (await stripTabs(window)).map(({ title, focused }) => ({ title, focused })))
    .toEqual([
      { title: path.basename(first.path), focused: true },
      { title: path.basename(second.path), focused: false }
    ]);
  const page = await focusedTabPage(electronApp, 2);
  await firstGraphDrawn(page, first.commits.length);
  const logged = await closeAndReadLog();
  expect(logged).toContain(`tabs: restoring ${spelled(first)}`);
  expect(logged).not.toContain("ERROR:");
});

test("a Tab whose folder has gone comes back saying so, until it is closed", async () => {
  const [kept, gone] = [fixtureRepo(), fixtureRepo()];
  let electronApp = await launch("--repo", kept.path);
  await focusedTabPage(electronApp);
  await launchAgain("--repo", gone.path);
  await focusedTabPage(electronApp, 2);
  await closeAndReadLog();
  const goneSpelled = spelled(gone);
  rmSync(gone.path, { recursive: true, force: true });

  electronApp = await launch();
  let window = await windowPage(electronApp);
  await expect(window.locator("#tabStrip .tab")).toHaveCount(2);
  const goneTab = window.locator("#tabStrip .tab", { hasText: path.basename(gone.path) });
  await goneTab.click();
  const page = await focusedTabPage(electronApp, 2);
  await expect(page.locator("p")).toHaveText(
    `Cannot open ${goneSpelled}: it is not a Git repository.`
  );
  await goneTab.locator(".tabClose").click();
  await expect(window.locator("#tabStrip .tab")).toHaveCount(1);
  expect(await closeAndReadLog()).toContain(`tabs: cannot restore ${goneSpelled}`);

  electronApp = await launch();
  window = await windowPage(electronApp);
  await expect
    .poll(async () => (await stripTabs(window)).map(({ title }) => title))
    .toEqual([path.basename(kept.path)]);
});

test("a Tab whose folder is deleted while it is open stops watching it, says so once, and the app goes on (#515)", async () => {
  const [kept, deleted] = [fixtureRepo(), fixtureRepo()];
  const deletedSpelled = spelled(deleted);
  const electronApp = await launch("--repo", kept.path);
  const window = await windowPage(electronApp);
  await focusedTabPage(electronApp);
  // Every event a watch on the deleted Tab's folder is given, counted in the
  // main process: on Windows such a watch is sent events without end once its
  // folder is gone, and never closed.
  await electronApp.evaluate((_, folder) => {
    const node = process.mainModule!.require.bind(process.mainModule);
    const fs = node("node:fs") as typeof import("node:fs");
    const counts = globalThis as Record<string, unknown>;
    counts.rootWatchEvents = 0;
    const realWatch = fs.watch;
    fs.watch = ((target: string, ...rest: unknown[]) => {
      const listener = rest.at(-1);
      if (String(target).replace(/\\/g, "/") !== folder || typeof listener !== "function") {
        return (realWatch as (...args: unknown[]) => unknown)(target, ...rest);
      }
      return (realWatch as (...args: unknown[]) => unknown)(
        target,
        ...rest.slice(0, -1),
        (...args: unknown[]) => {
          counts.rootWatchEvents = (counts.rootWatchEvents as number) + 1;
          (listener as (...args: unknown[]) => void)(...args);
        }
      );
    }) as typeof fs.watch;
  }, deletedSpelled);
  const events = () =>
    electronApp.evaluate(() => (globalThis as Record<string, unknown>).rootWatchEvents as number);
  await launchAgain("--repo", deleted.path);
  const page = await focusedTabPage(electronApp, 2);
  await firstGraphDrawn(page, deleted.commits.length);

  await removeOnceUnlocked(deleted.path);
  const stopped = `Stopped watching ${deletedSpelled}: the folder is not there any more`;
  const log = () => readFileSync(path.join(scratch, "userData", "logs", "main.log"), "utf8");
  await expect.poll(log).toContain(stopped);
  // Its watch heard of it, and hears nothing more.
  const heard = await events();
  expect(heard).toBeGreaterThan(0);
  await page.waitForTimeout(1_000);
  expect(await events()).toBe(heard);

  // The app still answers: the other Tab is brought to the front and drawn,
  // and the deleted one closed.
  const keptTab = window.locator("#tabStrip .tab", { hasText: path.basename(kept.path) });
  await keptTab.click();
  await expect
    .poll(async () => (await stripTabs(window)).find(({ focused }) => focused)?.title)
    .toBe(path.basename(kept.path));
  const keptPage = await focusedTabPage(electronApp, 2);
  await firstGraphDrawn(keptPage, kept.commits.length);
  const deletedTab = window.locator("#tabStrip .tab", { hasText: path.basename(deleted.path) });
  await deletedTab.locator(".tabClose").click();
  await expect(window.locator("#tabStrip .tab")).toHaveCount(1);

  const logged = await closeAndReadLog();
  expect(logged.split(stopped).length - 1).toBe(1);
});

test("closing the last Tab opens a new tab in its place, with nothing to run the graph's commands on", async () => {
  const repo = fixtureRepo();
  const electronApp = await launch("--repo", repo.path);
  const window = await windowPage(electronApp);
  await focusedTabPage(electronApp);
  expect(await menuEnabled(electronApp, FETCH_REMOTE)).toBe(true);

  await window.locator("#tabStrip .tab .tabClose").click();

  await expectOnlyNewTab(window);
  const welcome = await focusedNewTabPage(electronApp);
  await expect(welcome.locator("#welcome .welcomeActions")).toBeVisible();
  // The window's page and the new tab's: the closed Tab's page is gone.
  await expect.poll(() => electronApp.windows().length).toBe(2);
  expect(await menuEnabled(electronApp, FETCH_REMOTE)).toBe(false);
  expect(await closeAndReadLog()).not.toContain("ERROR:");
});

/** A git server on this machine that asks for credentials and takes none:
 *  every request is answered 401 (ADR-0032). It keeps the credentials each
 *  request came with, decoded. */
async function serverAskingForCredentials() {
  const received: string[] = [];
  /** The connections git has open to it: a git waiting on its prompt keeps
   *  one, and lets it go once it is done. */
  const connections = new Set<Socket>();
  const server = http.createServer((request, response) => {
    const auth = request.headers.authorization;
    if (auth?.startsWith("Basic ")) {
      received.push(Buffer.from(auth.slice("Basic ".length), "base64").toString());
    }
    response.writeHead(401, { "WWW-Authenticate": 'Basic realm="ging-e2e"' });
    response.end();
  });
  server.on("connection", (socket) => {
    connections.add(socket);
    socket.on("close", () => connections.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/repo.git`,
    /** How the askpass prompt names it: `GING: <host>`, the user name in
     *  the host when git asks for the password. */
    asking: new RegExp(`^GING: http://(\\w+@)?127\\.0\\.0\\.1:${port}`),
    received,
    /** How many connections git still has open. */
    openConnections: () => connections.size,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

/** A git server on this machine that never answers: a fetch from it stays on
 *  the network, its connection open, until something stops its git (#450). */
async function serverNeverAnswering() {
  const connections = new Set<Socket>();
  const server = http.createServer(() => {
    /* never answered */
  });
  server.on("connection", (socket) => {
    connections.add(socket);
    socket.on("close", () => connections.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/repo.git`,
    openConnections: () => connections.size,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

/** Start a fetch in Tab `tab` from the menu, and wait for git to be on the
 *  network to `server`. */
async function fetchHanging(
  electronApp: ElectronApplication,
  tab: Locator,
  server: { openConnections: () => number }
): Promise<void> {
  await tab.click();
  await expect(tab).toContainClass("focused");
  expect(await clickMenu(electronApp, FETCH_REMOTE)).toBe(true);
  await expect.poll(server.openConnections, { timeout: 15_000 }).toBeGreaterThan(0);
}

/** Start a fetch in Tab `tab` from the menu, and wait for git's question for
 *  a username in its page. */
async function fetchAsking(
  electronApp: ElectronApplication,
  tab: Locator,
  page: Page,
  asking: RegExp
): Promise<void> {
  await tab.click();
  await expect(tab).toContainClass("focused");
  expect(await clickMenu(electronApp, FETCH_REMOTE)).toBe(true);
  await expect(credentialPrompt(page).message).toHaveText(asking, {
    timeout: GIT_PROMPT_BUDGET_MS
  });
}

/** The credential prompt shown in `page`: what it names, and its field. */
function credentialPrompt(page: Page) {
  return {
    message: page.locator("#hostPrompt .hostPromptMessage"),
    field: page.locator("#hostPromptInput")
  };
}

/** Answer the prompt in `page` asking for `what` of the server `asking`
 *  names, with `text`, once git has asked it: the password's prompt comes
 *  only after the username's answer, from a helper of its own. */
async function answer(
  page: Page,
  asking: RegExp,
  what: "Username" | "Password",
  text: string
): Promise<void> {
  const { message, field } = credentialPrompt(page);
  const prompt = { timeout: GIT_PROMPT_BUDGET_MS };
  await expect(message).toHaveText(asking, prompt);
  await expect(field).toHaveAttribute("placeholder", new RegExp(what), prompt);
  await field.fill(text);
  await field.press("Enter");
}

test("two Tabs fetching from servers that ask for credentials each ask in their own page", async () => {
  const servers = [await serverAskingForCredentials(), await serverAskingForCredentials()];
  try {
    const repos = [fixtureRepo(), fixtureRepo()];
    repos.forEach((repo, i) =>
      execFileSync("git", ["remote", "add", "origin", servers[i].url], { cwd: repo.path, env })
    );
    const electronApp = await launch("--repo", repos[0].path);
    await answerMessageBoxes(electronApp);
    const window = await windowPage(electronApp);
    const firstPage = await focusedTabPage(electronApp);
    await firstGraphDrawn(firstPage, repos[0].commits.length);
    await launchAgain("--repo", repos[1].path);
    const secondPage = await focusedTabPage(electronApp, 2);
    await firstGraphDrawn(secondPage, repos[1].commits.length);
    const [firstTab, secondTab] = await window.locator("#tabStrip .tab").all();

    // The menu's fetch runs in the focused Tab: the first, then the second,
    // each fetch left waiting on git's question for a username.
    await fetchAsking(electronApp, firstTab, firstPage, servers[0].asking);
    await fetchAsking(electronApp, secondTab, secondPage, servers[1].asking);

    // Each asked in its own page only — one prompt there, its own server's —
    // and only the Tab behind is marked in the strip as asking: the one in
    // front shows its prompt itself.
    const prompt = { timeout: GIT_PROMPT_BUDGET_MS };
    await expect(credentialPrompt(firstPage).message).toHaveCount(1, prompt);
    await expect(credentialPrompt(firstPage).message).toHaveText(servers[0].asking, prompt);
    await expect(firstTab.locator(".tabAsking")).toHaveCount(1);
    await expect(secondTab.locator(".tabAsking")).toHaveCount(0);

    // Answered in each page, and each answer reaches its own Tab's git.
    await answer(secondPage, servers[1].asking, "Username", "bob");
    await answer(secondPage, servers[1].asking, "Password", "secret-b");
    await firstTab.click();
    await expect(firstTab.locator(".tabAsking")).toHaveCount(0);
    await answer(firstPage, servers[0].asking, "Username", "alice");
    await answer(firstPage, servers[0].asking, "Password", "secret-a");
    await expect.poll(() => servers[0].received).toEqual(["alice:secret-a"]);
    await expect.poll(() => servers[1].received).toEqual(["bob:secret-b"]);
    await expect(window.locator("#tabStrip .tabAsking")).toHaveCount(0);
  } finally {
    await Promise.all(servers.map((server) => server.close()));
    await app?.close();
    app = null;
  }
});

/** A fixture repository whose `origin` is `server`. */
function repoFetchingFrom(server: { url: string }): FixtureRepo {
  const repo = fixtureRepo();
  execFileSync("git", ["remote", "add", "origin", server.url], { cwd: repo.path, env });
  return repo;
}

test("closing a Tab while its git waits on a prompt lets that git go", async () => {
  const server = await serverAskingForCredentials();
  try {
    const repo = repoFetchingFrom(server);
    const electronApp = await launch("--repo", repo.path);
    await answerMessageBoxes(electronApp);
    const window = await windowPage(electronApp);
    const page = await focusedTabPage(electronApp);
    await firstGraphDrawn(page, repo.commits.length);
    const tab = window.locator("#tabStrip .tab");
    await fetchAsking(electronApp, tab, page, server.asking);
    expect(server.openConnections()).toBeGreaterThan(0);

    await tab.locator(".tabClose").click();

    // The prompt answered as dismissed: git is done, and so is its connection.
    await expectOnlyNewTab(window);
    await expect.poll(server.openConnections, { timeout: 15_000 }).toBe(0);
    expect(await closeAndReadLog()).not.toContain("ERROR:");
  } finally {
    await app?.close();
    app = null;
    await server.close();
  }
});

test("quitting while a Tab's git waits on a prompt quits, and lets that git go", async () => {
  const server = await serverAskingForCredentials();
  try {
    const repos = [repoFetchingFrom(server), fixtureRepo()];
    const electronApp = await launch("--repo", repos[0].path);
    await answerMessageBoxes(electronApp);
    const window = await windowPage(electronApp);
    const page = await focusedTabPage(electronApp);
    await firstGraphDrawn(page, repos[0].commits.length);
    // A second Tab, so the one asking is not the last to be disposed of.
    await launchAgain("--repo", repos[1].path);
    await focusedTabPage(electronApp, 2);
    await fetchAsking(electronApp, window.locator("#tabStrip .tab").first(), page, server.asking);

    // Closing the app waits for its process to exit.
    const logged = await closeAndReadLog();
    await expect.poll(server.openConnections, { timeout: 15_000 }).toBe(0);
    expect(logged).not.toContain("ERROR:");

    // Both Tabs are still what the next session opens.
    const reopened = await windowPage(await launch());
    await expect(reopened.locator("#tabStrip .tab")).toHaveCount(2);
  } finally {
    await app?.close();
    app = null;
    await server.close();
  }
});

test("closing a Tab while its fetch waits on a server that never answers stops that git", async () => {
  const server = await serverNeverAnswering();
  try {
    const repo = repoFetchingFrom(server);
    const electronApp = await launch("--repo", repo.path);
    await answerMessageBoxes(electronApp);
    const window = await windowPage(electronApp);
    const page = await focusedTabPage(electronApp);
    await firstGraphDrawn(page, repo.commits.length);
    const tab = window.locator("#tabStrip .tab");
    await fetchHanging(electronApp, tab, server);

    await tab.locator(".tabClose").click();

    // Nothing but a kill ends this git: the server never answers.
    await expectOnlyNewTab(window);
    await expect.poll(server.openConnections, { timeout: 15_000 }).toBe(0);
    expect(await closeAndReadLog()).not.toContain("ERROR:");
  } finally {
    await app?.close();
    app = null;
    await server.close();
  }
});

test("quitting while a Tab's fetch waits on a server that never answers stops that git", async () => {
  const server = await serverNeverAnswering();
  try {
    const repo = repoFetchingFrom(server);
    const electronApp = await launch("--repo", repo.path);
    await answerMessageBoxes(electronApp);
    const window = await windowPage(electronApp);
    const page = await focusedTabPage(electronApp);
    await firstGraphDrawn(page, repo.commits.length);
    await fetchHanging(electronApp, window.locator("#tabStrip .tab"), server);

    const logged = await closeAndReadLog();
    await expect.poll(server.openConnections, { timeout: 15_000 }).toBe(0);
    expect(logged).not.toContain("ERROR:");
  } finally {
    await app?.close();
    app = null;
    await server.close();
  }
});

/** The graph's own Fetch button in `page`, until git is on the network to
 *  `server`. */
async function fetchButtonHanging(
  page: Page,
  server: { openConnections: () => number }
): Promise<void> {
  await page.locator("#fetchBtn").click();
  await expect.poll(server.openConnections, { timeout: 15_000 }).toBeGreaterThan(0);
}

test("closing a Tab while its graph's Fetch button waits on a server that never answers stops that git", async () => {
  const server = await serverNeverAnswering();
  try {
    const repo = repoFetchingFrom(server);
    const electronApp = await launch("--repo", repo.path);
    await answerMessageBoxes(electronApp);
    const window = await windowPage(electronApp);
    const page = await focusedTabPage(electronApp);
    await firstGraphDrawn(page, repo.commits.length);
    await fetchButtonHanging(page, server);

    await window.locator("#tabStrip .tab .tabClose").click();

    await expectOnlyNewTab(window);
    await expect.poll(server.openConnections, { timeout: 15_000 }).toBe(0);
    expect(await closeAndReadLog()).not.toContain("ERROR:");
  } finally {
    await app?.close();
    app = null;
    await server.close();
  }
});

test("quitting while a Tab's graph's Fetch button waits on a server that never answers stops that git", async () => {
  const server = await serverNeverAnswering();
  try {
    const repo = repoFetchingFrom(server);
    const electronApp = await launch("--repo", repo.path);
    await answerMessageBoxes(electronApp);
    const page = await focusedTabPage(electronApp);
    await firstGraphDrawn(page, repo.commits.length);
    await fetchButtonHanging(page, server);

    const logged = await closeAndReadLog();
    await expect.poll(server.openConnections, { timeout: 15_000 }).toBe(0);
    expect(logged).not.toContain("ERROR:");
  } finally {
    await app?.close();
    app = null;
    await server.close();
  }
});

/** The processes of this test's app running now, by its user data folder:
 *  one started by `app.relaunch`, which Playwright does not hold. */
function appProcesses(): number[] {
  const userData = `--user-data-dir=${path.join(scratch, "userData")}`;
  return execFileSync("ps", ["-A", "-o", "pid=,command="], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line.includes(userData))
    .map((line) => Number(line.trim().split(" ")[0]));
}

function signal(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(pid, name);
  } catch {
    /* gone already */
  }
}

// While quitting waits on the git it stopped, the window is gone and the
// single-instance lock still held: a launch then is handed to the app that is
// going (#539). It is not lost: the app starts again once it has gone, and
// opens what that launch named.
test("a launch while quitting waits on a stopped git starts the app again, opening what it named", async () => {
  // A POSIX shell for the helper; on Windows `taskkill /F` ends it with the rest.
  test.skip(process.platform === "win32", "the helper that outlives its kill is a shell script");
  // A credential helper that a kill does not end, holding git's stderr:
  // quitting waits on it for all of its QUIT_WAITS_FOR_GIT_MS.
  const helperPidFile = path.join(scratch, "helper-pid");
  const helper = path.join(scratch, "stubborn-helper");
  writeFileSync(
    helper,
    `#!/bin/sh\ntrap '' TERM HUP INT\necho $$ > '${helperPidFile}'\nexec sleep 60\n`,
    { mode: 0o755 }
  );
  const server = await serverAskingForCredentials();
  const repo = repoFetchingFrom(server);
  execFileSync("git", ["config", "credential.helper", helper], { cwd: repo.path, env });
  const named = fixtureRepo();
  try {
    const electronApp = await launch("--repo", repo.path);
    await answerMessageBoxes(electronApp);
    const window = await windowPage(electronApp);
    const page = await focusedTabPage(electronApp);
    await firstGraphDrawn(page, repo.commits.length);
    expect(await clickMenu(electronApp, FETCH_REMOTE)).toBe(true);
    await expect.poll(() => existsSync(helperPidFile), { timeout: 15_000 }).toBe(true);
    const exited = new Promise((resolve) => electronApp.process().once("exit", resolve));

    await electronApp.evaluate(({ app: electron }) => electron.quit());
    await window.waitForEvent("close");
    // Handed to the app that is quitting, which takes it: this one exits 0.
    await launchAgain("--repo", named.path);
    await exited;
    app = null;

    const log = () => readFileSync(path.join(scratch, "userData", "logs", "main.log"), "utf8");
    expect(log()).toContain("launch: came while quitting, starting again with it once quit");
    // The app again, by itself, with what the launch named open in a Tab.
    await expect.poll(log, { timeout: 30_000 }).toContain(`launch: opening ${spelled(named)}`);
  } finally {
    if (existsSync(helperPidFile)) signal(Number(readFileSync(helperPidFile, "utf8")), "SIGKILL");
    // The app `app.relaunch` started: Playwright does not hold it.
    appProcesses().forEach((pid) => signal(pid, "SIGTERM"));
    await expect.poll(appProcesses, { timeout: 15_000 }).toEqual([]);
    await server.close();
  }
});

test("a Tab's page asking for another Tab's repository stays on its own", async () => {
  const [first, second] = [fixtureRepo(), fixtureRepo()];
  const electronApp = await launch("--repo", first.path);
  const window = await windowPage(electronApp);
  const firstPage = await focusedTabPage(electronApp);
  await launchAgain("--repo", second.path);
  await focusedTabPage(electronApp, 2);
  await window.locator("#tabStrip .tab").first().click();

  // Shown its own repository alone: no repo dropdown to pick another from.
  await expect(firstPage.locator("#repoTitleName")).toHaveText(path.basename(first.path));
  await expect(firstPage.locator("#repoTitle")).not.toContainClass("multipleRepos");
  // And a page that asks all the same, as the graph's own selectRepo would.
  await firstPage.evaluate((repo) => {
    (globalThis as unknown as { acquireVsCodeApi(): { postMessage(m: unknown): void } })
      .acquireVsCodeApi()
      .postMessage({ command: "selectRepo", repo });
  }, spelled(second));
  await firstPage.locator("#refreshBtn").click();
  await firstGraphDrawn(firstPage, first.commits.length);

  const logged = await closeAndReadLog();
  expect(logged).toContain(
    `tabs: the Tab on ${spelled(first)} stays on it, not ${spelled(second)}`
  );
  expect(logged).not.toContain("ERROR:");
  // Each Tab still on its own repository after a restart.
  const reopened = await windowPage(await launch());
  await expect
    .poll(async () => (await stripTabs(reopened)).map(({ title }) => title))
    .toEqual([path.basename(first.path), path.basename(second.path)]);
});

test("a Tab's page reloaded keeps its Tab and its graph", async () => {
  const repo = fixtureRepo();
  const electronApp = await launch("--repo", repo.path);
  const page = await focusedTabPage(electronApp);
  await firstGraphDrawn(page, repo.commits.length);

  await page.reload();

  await firstGraphDrawn(page, repo.commits.length);
  expect(await tabPage(electronApp, Number(new URL(page.url()).searchParams.get("id")))).toBe(page);
  expect(await closeAndReadLog()).not.toContain("ERROR:");
});
