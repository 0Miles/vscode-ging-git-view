import path from "node:path";
import { createInterface } from "node:readline";

import { _electron, type ElectronApplication } from "@playwright/test";

import { slowGitEnv } from "./slowGit";

/** The app as `electron .` runs it: package.json's `main`, built into out/. */
export const APP_DIR = path.resolve(__dirname, "..");
/** In Node, the `electron` package is the path to its binary. */
export const ELECTRON = require("electron") as unknown as string;
/** Loaded ahead of the app's main: see quietWindows.js. */
const QUIET_WINDOWS = path.join(__dirname, "quietWindows.js");

/**
 * What every E2E launch loads ahead of the app's main, as Electron's own `-r`
 * switches: exitWithRunner.js always, so a run that is killed leaves no app
 * behind; quietWindows.js unless `GING_E2E_SHOW=1`.
 */
export function preloads(): string[] {
  const exitWithRunner = ["-r", path.join(__dirname, "exitWithRunner.js")];
  return process.env.GING_E2E_SHOW === "1"
    ? exitWithRunner
    : [...exitWithRunner, "-r", QUIET_WINDOWS];
}

/**
 * Start the app the way every E2E does: `args` as on its command line (the app
 * directory among them), `env` for it and its git — always given, and always
 * one of `isolatedGitEnv`'s, so no launch reads the developer's own git
 * configuration (#602). It runs in that env's home, outside any repository:
 * the app's git with no repository to run in runs in the app's working folder,
 * which would otherwise be this checkout, its config the developer's own
 * (`user.email` among it, #602). Its windows are drawn out
 * of the user's sight and never take the keyboard or the mouse
 * (quietWindows.js), so a local run leaves the desktop alone;
 * `GING_E2E_SHOW=1` shows them as the app would, to watch a run. It goes
 * when the run that launched it does, however that run ends
 * (exitWithRunner.js). `GING_E2E_SLOW_GIT_MS` slows its git (slowGit.ts).
 */
export async function launchApp(
  args: string[],
  env: NodeJS.ProcessEnv
): Promise<ElectronApplication> {
  const app = await _electron.launch({
    executablePath: ELECTRON,
    args: [...preloads(), ...args],
    env: slowGitEnv(env) as Record<string, string>,
    cwd: env.HOME
  });
  showFirstGraphSteps(app);
  return app;
}

/** The app's times for each step of a Tab's first graph (`firstGraph step`,
 *  firstGraphTimes.ts, #490), from its log on stdout into the test's output,
 *  where CI keeps them: its log file goes with the test's folder. */
function showFirstGraphSteps(app: ElectronApplication): void {
  const stdout = app.process().stdout;
  if (stdout === null) return;
  createInterface({ input: stdout }).on("line", (line) => {
    const step = /firstGraph step .*/.exec(line);
    // eslint-disable-next-line no-console -- the run's output is where CI keeps it
    if (step !== null) console.log(step[0]);
  });
}
