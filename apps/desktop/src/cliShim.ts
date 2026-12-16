/* The `ging` command (#710): open a repository in GING from a terminal.
 *
 * The command is a shim script shipped with the app (build-resources/cli):
 * `ging` for Linux and macOS, `ging.cmd` for Windows. It runs the app's own
 * executable with `CLI_SWITCH` first and the user's arguments after it, and
 * nothing else: the installers turn the RunAsNode fuse off (#708), so the
 * executable cannot run a Node script for it, and a batch file cannot read
 * its own arguments safely (it splits `--user-data-dir=C:\x` at the `=`). The
 * arguments are this module's to read, the same on every platform.
 *
 * The app, started so, takes no lock and opens no window: it starts itself
 * again with the arguments `cliLaunchArgs` makes, detached from the terminal
 * and without its stdio, and exits 0 once that has started — and with it the
 * shim, so the terminal is back at once. What the second start opens is the
 * app's usual launch to decide (launchArgs.ts, repoToOpen.ts): handed to the
 * running instance when there is one, and logged there as
 * `launch: repository …`. */

import type { ChildProcess, SpawnOptions } from "node:child_process";
import path from "node:path";

import {
  appArgument,
  type LaunchCommandLine,
  type LaunchRuntime,
  userArguments
} from "./launchArgs";

/** What the shim scripts start the app's executable with, as its first
 *  argument. */
export const CLI_SWITCH = "--ging-cli";

/**
 * The arguments to start the app with for `commandLine`, a shim's: after
 * `CLI_SWITCH`, each switch as it is and each path made absolute from the
 * shim's working directory — or that directory itself when there is no path,
 * so a bare `ging` opens the repository the terminal is in. In an unpackaged
 * build the runtime's switches and the app's path (absolute) come first.
 *
 * More than one path is handed on as given: the app refuses a command line
 * naming more than one repository (`parseLaunchArgs`), as it does any other.
 *
 * `null` when `commandLine` is not a shim's: its first argument is not
 * `CLI_SWITCH`.
 */
export function cliLaunchArgs(
  commandLine: LaunchCommandLine,
  runtime: LaunchRuntime
): string[] | null {
  const { argv, workingDirectory } = commandLine;
  const user = userArguments(argv, runtime);
  if (user[0] !== CLI_SWITCH) return null;
  // The runtime's switches, then — unpackaged — the app's path, last.
  const prefix = argv.slice(1, argv.length - user.length);
  const app = appArgument(commandLine, runtime);
  if (app !== null) prefix[prefix.length - 1] = app;
  const given = user.slice(1);
  const args = given.map((arg) =>
    arg.startsWith("-") ? arg : path.resolve(workingDirectory, arg)
  );
  if (!given.some((arg) => !arg.startsWith("-"))) args.push(path.resolve(workingDirectory));
  return [...prefix, ...args];
}

/** Node's `spawn`, as far as `startDetached` uses it. */
export type Spawn = (
  command: string,
  args: string[],
  options: SpawnOptions
) => Pick<ChildProcess, "once" | "unref">;

/**
 * Start `executable` with `args` in `cwd`, detached from this process and
 * its terminal — its own process group, no stdio — and let it go: settled
 * once it has started, or failed to.
 */
export function startDetached(
  spawn: Spawn,
  executable: string,
  args: string[],
  cwd: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
