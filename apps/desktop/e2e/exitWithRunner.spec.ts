import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

import { expect, test } from "@playwright/test";

import { isolatedGitEnv } from "./fixtureRepo";
import { APP_DIR, ELECTRON, preloads } from "./launch";

/**
 * A launcher as the Playwright worker is one: Playwright's own launch, in a
 * node process of its own, with what `launchApp` gives Electron. It prints
 * the app's pid once its window is up (written out: `console.log` would
 * color a number, the run's FORCE_COLOR passed on), and stays.
 */
const LAUNCHER = `
const { _electron } = require("@playwright/test");
_electron.launch(JSON.parse(process.env.GING_E2E_LAUNCH)).then(async (app) => {
  await app.firstWindow();
  process.stdout.write(String(app.process().pid) + "\\n");
});
`;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

let scratch: string;
let appPid: number | undefined;

test.beforeEach(() => {
  scratch = mkdtempSync(path.join(os.tmpdir(), "ging-e2e-"));
  appPid = undefined;
});

test.afterEach(() => {
  // What the test did not see go: its process group, Electron's helpers with it.
  if (appPid !== undefined && alive(appPid)) {
    try {
      process.kill(process.platform === "win32" ? appPid : -appPid, "SIGKILL");
    } catch {
      // gone meanwhile
    }
  }
  rmSync(scratch, { recursive: true, force: true });
});

// Outside Windows: there Playwright starts Electron through a shell, which
// outlives its launcher (exitWithRunner.js).
test("an app whose launcher is killed outright quits on its own", async () => {
  test.skip(process.platform === "win32", "Electron's parent there is a shell");
  const launcher = spawn(process.execPath, ["-e", LAUNCHER], {
    cwd: APP_DIR,
    env: {
      ...isolatedGitEnv(path.join(scratch, "home")),
      GING_E2E_LAUNCH: JSON.stringify({
        executablePath: ELECTRON,
        args: [...preloads(), APP_DIR, `--user-data-dir=${path.join(scratch, "userData")}`],
        // As launchApp's: outside any repository.
        cwd: path.join(scratch, "home")
      })
    },
    stdio: ["ignore", "pipe", "inherit"]
  });
  appPid = Number(
    await new Promise<string>((resolve) =>
      createInterface({ input: launcher.stdout }).once("line", resolve)
    )
  );
  expect(alive(appPid)).toBe(true);

  // Killed as an agent or a shell tears it down: no chance to stop anything.
  launcher.kill("SIGKILL");

  // Within the look (1 s) and the quit's grace (10 s) of exitWithRunner.js.
  await expect.poll(() => alive(appPid!), { timeout: 20_000 }).toBe(false);
});
