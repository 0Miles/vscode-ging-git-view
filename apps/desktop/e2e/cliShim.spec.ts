import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import {
  type Browser,
  chromium,
  type ElectronApplication,
  expect,
  type Page,
  test
} from "@playwright/test";

import { type FixtureRepo, isolatedGitEnv, makeFixtureRepo } from "./fixtureRepo";
import { APP_DIR, ELECTRON, launchApp } from "./launch";
import { FIRST_GRAPH_BUDGET_MS, focusedTabPage, stripTabs } from "./tabPages";

// The `ging` command (#710), end to end: its launch starts the app again,
// detached, and exits 0 at once; the app it started opens the repository in
// a Tab, or hands it to the instance already running, which does.
//
// Which command runs:
// - By default (ci.yml's desktop-e2e), the unpackaged build as the shim
//   script starts the app's executable: Electron, the app directory, then
//   CLI_SWITCH and the command's arguments.
// - With `GING_E2E_CLI` set to an installed shim — /usr/bin/ging,
//   resources\bin\ging.cmd, GING.app/Contents/Resources/bin/ging — that shim
//   (desktop-release.yml's installer smoke). The running instance is then
//   `GING_E2E_APP`'s, the inspectable copy (launch.ts): the shim's app hands
//   it the launch through the single-instance lock, whose scope is the user
//   data folder both are given.
//
// The app the command starts is not Playwright's: it is read through its
// pages over Chromium's remote debugging port, which the command hands on
// like any other switch, and closed through its window.

const INSTALLED_CLI = process.env.GING_E2E_CLI || null;
/** What the shim scripts start the app's executable with first
 *  (build-resources/cli, src/cliShim.ts). */
const CLI_SWITCH = "--ging-cli";

let scratch: string;
let env: NodeJS.ProcessEnv;
let app: ElectronApplication | null = null;
/** The app the command started, read over its debugging port. */
let started: Browser | null = null;
let repo: FixtureRepo | null = null;

const userData = () => path.join(scratch, "userData");

/** Chromium's sandbox needs what the CI runner restricts (ADR-0032): its
 *  launches go without it, as Playwright's own do on Linux. */
const sandbox = process.platform === "linux" ? ["--no-sandbox"] : [];

/** `text` as one argument for cmd.exe, which runs ging.cmd. */
const cmdQuote = (text: string) => `"${text}"`;

/**
 * Run the command with `args` in `cwd` until it exits: its exit code. It is
 * given the test's env, so the app it starts reads no git configuration of
 * the developer's (#602).
 */
function runCommand(given: string[], cwd: string): Promise<number | null> {
  // Ahead of the app directory, unpackaged: Electron's own switches, which the
  // app started again is given as well. Installed, among the command's: the
  // app hands every switch on.
  const args = [...sandbox, ...given];
  const command =
    INSTALLED_CLI === null
      ? spawn(ELECTRON, [...sandbox, APP_DIR, CLI_SWITCH, ...given], {
          cwd,
          env,
          stdio: "ignore"
        })
      : process.platform === "win32"
        ? // A batch file runs only through cmd.exe (Node refuses to spawn one).
          spawn(
            "cmd.exe",
            ["/d", "/s", "/c", cmdQuote([INSTALLED_CLI, ...args].map(cmdQuote).join(" "))],
            { cwd, env, stdio: "ignore", windowsVerbatimArguments: true }
          )
        : spawn(INSTALLED_CLI, args, { cwd, env, stdio: "ignore" });
  return new Promise((resolve, reject) => {
    command.once("error", reject);
    command.once("exit", resolve);
  });
}

/** A TCP port nothing listens on now. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** The started app's window page, the tab strip, once it is there. */
async function stripOf(browser: Browser): Promise<Page> {
  const find = () =>
    browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((page) => page.url() === "ging://app/");
  await expect.poll(() => find() !== undefined).toBe(true);
  return find()!;
}

/** The app's log line for a launch naming `fixture`. Matched by the folder's
 *  name: the command takes the folder from its working directory, which the
 *  system may spell another way than the test does (macOS's /private/var for
 *  /var, Windows' short names). */
function launchLogged(fixture: FixtureRepo): RegExp {
  const name = path.basename(fixture.path).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^.*launch: repository .*[\\\\/]${name}$`, "m");
}

/** Close the app the command started, through its window — the last one,
 *  so the app quits and writes its log out — and wait for it to be gone. */
async function closeStarted(): Promise<void> {
  if (started === null) return;
  const browser = started;
  started = null;
  const gone = new Promise<void>((resolve) => browser.once("disconnected", () => resolve()));
  const strip = await stripOf(browser);
  await strip
    .evaluate(() => window.close())
    .catch(() => {
      // The page went with the window before answering.
    });
  await gone;
}

test.beforeEach(() => {
  scratch = mkdtempSync(path.join(os.tmpdir(), "ging-e2e-"));
  env = isolatedGitEnv(path.join(scratch, "home"));
  repo = makeFixtureRepo(env);
});

test.afterEach(async () => {
  await closeStarted().catch(() => {});
  await app?.close();
  app = null;
  for (const dir of [scratch, repo?.path]) {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
  repo = null;
});

test("opens the repository it names, relative to the terminal, in a Tab of an app it starts, and is gone first", async () => {
  // Unpackaged, the app it starts runs without launch.ts's preloads, so its
  // window is on the desktop and takes the keyboard: CI's, not a local run's.
  test.skip(!process.env.CI, "shows a window: run in CI");
  const fixture = repo!;
  const port = await freePort();

  const code = await runCommand(
    [
      "--lang=en-US",
      `--user-data-dir=${userData()}`,
      `--remote-debugging-port=${port}`,
      // Relative: the command makes it absolute from the terminal's folder.
      path.basename(fixture.path)
    ],
    path.dirname(fixture.path)
  );
  expect(code).toBe(0);

  // The command has exited; the app it started is still there to connect to.
  await expect
    .poll(
      async () => {
        started = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null);
        return started !== null;
      },
      { timeout: FIRST_GRAPH_BUDGET_MS }
    )
    .toBe(true);
  const strip = await stripOf(started!);
  await expect
    .poll(() => stripTabs(strip), { timeout: FIRST_GRAPH_BUDGET_MS })
    .toEqual([expect.objectContaining({ title: path.basename(fixture.path), focused: true })]);

  await closeStarted();
  const logged = readFileSync(path.join(userData(), "logs", "main.log"), "utf8");
  expect(logged).toMatch(launchLogged(fixture));
  expect(logged).not.toContain("ERROR:");
});

test("hands the repository to the app already running, which opens it there", async () => {
  const fixture = repo!;
  app = await launchApp(["--lang=en-US", APP_DIR, `--user-data-dir=${userData()}`], env);

  // The command, given the running app's user data folder: no path given, so
  // the folder it runs in.
  const code = await runCommand(["--lang=en-US", `--user-data-dir=${userData()}`], fixture.path);
  expect(code).toBe(0);

  const page = await focusedTabPage(app);
  await expect(page.locator("#repoTitleName")).toHaveText(path.basename(fixture.path));

  // Still running: the command was gone before it.
  expect(app.process().exitCode).toBeNull();
  await app.close();
  app = null;
  const logged = readFileSync(path.join(userData(), "logs", "main.log"), "utf8");
  expect(logged).toMatch(launchLogged(fixture));
  expect(logged).not.toContain("ERROR:");
});
