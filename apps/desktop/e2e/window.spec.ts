import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { type ElectronApplication, expect, test } from "@playwright/test";

import { isolatedGitEnv } from "./fixtureRepo";
import { APP_DIR, ELECTRON, launchApp } from "./launch";
import { expectOnlyNewTab, focusedNewTabPage, windowPage } from "./tabPages";

let userDataDir: string;
let env: NodeJS.ProcessEnv;
let app: ElectronApplication;
let output: string;

/** The arguments a launch of this app gives Electron. Every launch gets its
 *  own user data directory, which is also the single-instance lock's scope, so
 *  a GING the developer has open is neither touched nor in the way. */
const appArgs = (...args: string[]) => [APP_DIR, `--user-data-dir=${userDataDir}`, ...args];

test.beforeEach(async () => {
  // Its real path: the app logs the repository it is handed as one, and on
  // macOS the temporary folder is reached through a link (/var is
  // /private/var), #602.
  userDataDir = mkdtempSync(path.join(realpathSync.native(os.tmpdir()), "ging-e2e-"));
  env = isolatedGitEnv(path.join(userDataDir, "home"));
  app = await launchApp(appArgs(), env);
  output = "";
  for (const stream of [app.process().stdout, app.process().stderr]) {
    stream?.on("data", (chunk: Buffer) => (output += chunk.toString()));
  }
});

test.afterEach(async () => {
  await app.close();
  rmSync(userDataDir, { recursive: true, force: true });
});

test("the desktop window opens on the desktop entry, themed after the system", async () => {
  // No repository named: the window's own page, a new tab below it (#501).
  const page = await windowPage(app);

  await expect(page.locator("html")).toHaveAttribute("data-ging-entry", "ging-desktop-entry");
  expect(
    await page.evaluate(() => typeof (globalThis as Record<string, unknown>).acquireVsCodeApi)
  ).toBe("function");

  const editorBackground = () =>
    page.evaluate(() =>
      document.documentElement.style.getPropertyValue("--vscode-editor-background")
    );
  // Each theme's editor background, the value VS Code's own theme gives it.
  const themes = {
    dark: { background: "#1f1f1f", bodyClass: "vscode-dark" },
    light: { background: "#ffffff", bodyClass: "vscode-light" }
  } as const;
  const dark = await app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors);
  const [from, to] = dark ? (["dark", "light"] as const) : (["light", "dark"] as const);

  expect(await editorBackground()).toBe(themes[from].background);
  await expect(page.locator("body")).toContainClass(themes[from].bodyClass);

  // The system switching theme, as far as the app can tell.
  await app.evaluate(({ nativeTheme }, kind) => {
    nativeTheme.themeSource = kind;
  }, to);
  await expect.poll(editorBackground).toBe(themes[to].background);
  await expect(page.locator("body")).toContainClass(themes[to].bodyClass);
  await expect(page.locator("body")).not.toContainClass(themes[from].bodyClass);
});

test("a second launch hands its repository to the first and exits", async () => {
  // The first: its window, its page — the strip — and the new tab it starts
  // on, a page of its own below it (#501). Nothing more opens.
  const window = await windowPage(app);
  const welcome = await focusedNewTabPage(app);
  const pages = [window, welcome];
  expect(app.windows()).toEqual(expect.arrayContaining(pages));
  expect(app.windows()).toHaveLength(pages.length);
  const repo = path.join(userDataDir, "repo");

  // Playwright adds --no-sandbox to the launch it makes on Linux; this one
  // needs it the same way (ADR-0032).
  const sandbox = process.platform === "linux" ? ["--no-sandbox"] : [];
  // A relative path, from the second launch's own working directory. The
  // unknown switch has to come back as ignored, not vanish: Electron's own
  // forwarded command line moves it out of place (LaunchCommandLine).
  const second = spawn(ELECTRON, [...sandbox, ...appArgs("--repo", "repo", "--frobnicate")], {
    cwd: userDataDir,
    env,
    stdio: "ignore"
  });
  const exitCode = await new Promise((resolve) => second.on("exit", resolve));

  expect(exitCode).toBe(0);
  await expect.poll(() => output).toContain(`launch: repository ${repo}`);
  await expect.poll(() => output).toMatch(/launch: ignored arguments .*"--frobnicate"/);
  // No window of the second's, and none opened by the first for it: the one
  // window, the same pages, its one new tab.
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  expect(app.windows()).toEqual(expect.arrayContaining(pages));
  expect(app.windows()).toHaveLength(pages.length);
  await expectOnlyNewTab(window);
});
