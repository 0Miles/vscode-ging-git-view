/* The app's helper mode (ADR-0039). The packaged app's RunAsNode fuse is off,
 * so git's askpass and sequence editor helpers cannot run its executable as
 * Node: git runs a helper's shell script, which starts the app itself with the
 * helper's bundled script and git's arguments. Before anything of the app's
 * own — the single-instance lock, a window, the log, the recent list — the
 * main process tells such a start from a user's, runs that helper in process
 * and exits with its exit code. */

import path from "node:path";

import { runAskpass, runAskpassSync } from "@ging/core/extension/askpass/askpassHelper";
import type { HelperLaunch } from "@ging/core/extension/helperLaunch";
import { runSequenceEditor } from "@ging/core/extension/sequenceEditor/sequenceEditorHelper";

import {
  appArgument,
  type LaunchCommandLine,
  type LaunchRuntime,
  userArguments
} from "./launchArgs";

/** git's helpers, each by the name of its bundled script in the helper
 *  folder (esbuild.js): the path the managers hand git, and so the argument
 *  git's start of the app carries. */
export const HELPER_SCRIPTS = {
  askpass: "askpassMain.js",
  sequenceEditor: "sequenceEditorMain.js"
} as const;

export type HelperName = keyof typeof HELPER_SCRIPTS;

/** A start of the app that is git running one of its helpers: which, and
 *  git's arguments to it (the prompt; the todo file). */
export type HelperCall = { helper: HelperName; args: string[] };

/** The one switch that names a value of its own (launchArgs.ts). */
const REPO_SWITCH = "--repo";

/**
 * The helper `commandLine` runs, or null for any other start of the app. The
 * helper's script is the first of the user's arguments that is no switch —
 * the Electron switches the app passes its helpers come before it
 * (`desktopHelperLaunch`) — and it is the helper's own script in
 * `helperDir`, no other file of that name.
 */
export function helperCall(
  commandLine: LaunchCommandLine,
  runtime: LaunchRuntime,
  helperDir: string,
  platform: NodeJS.Platform = process.platform
): HelperCall | null {
  const args = userArguments(commandLine.argv, runtime);
  const at = args.findIndex((arg) => !arg.startsWith("-"));
  if (at === -1 || args.slice(0, at).includes(REPO_SWITCH)) return null;
  const paths = platform === "win32" ? path.win32 : path.posix;
  const spell = (file: string) => {
    const resolved = paths.resolve(commandLine.workingDirectory, file);
    // Windows' file names are the same whatever their case.
    return platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  const script = spell(args[at]);
  for (const helper of Object.keys(HELPER_SCRIPTS) as HelperName[]) {
    if (script === spell(paths.join(helperDir, HELPER_SCRIPTS[helper]))) {
      return { helper, args: args.slice(at + 1) };
    }
  }
  return null;
}

/**
 * How the app's helpers start it again (helperLaunch.ts): as the app, not as
 * Node; with `--no-sandbox` when it was started with it — the sandbox a helper
 * start would need is the one this start went without, as under Playwright on
 * Linux — and, unpackaged, with the app's path ahead of the helper's script.
 */
export function desktopHelperLaunch(
  commandLine: LaunchCommandLine,
  runtime: LaunchRuntime
): HelperLaunch {
  return {
    kind: "app",
    switches: commandLine.argv.includes("--no-sandbox") ? ["--no-sandbox"] : [],
    appPath: appArgument(commandLine, runtime)
  };
}

/**
 * Run `call` in this process: its exit code.
 *
 * On Windows the helper does all its work before it returns — the sequence
 * editor always does, the askpass there talks to GING over its named pipe
 * with blocking reads — so the app exits while Electron is still running
 * its main script, before Chromium's browser start-up. A helper start that
 * outlived the main script crashed the installed app on Windows
 * (0x80000003, no output), whether it went on to ask GING or waited for
 * ready; one that ended within it exited 0 (ADR-0039). A Unix socket cannot
 * be opened as a file, so elsewhere the askpass asks GING asynchronously,
 * as VS Code's does.
 */
export function runHelper(
  { helper, args }: HelperCall,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): Promise<number> {
  if (helper === "sequenceEditor")
    return Promise.resolve().then(() => runSequenceEditor(args, env));
  if (platform === "win32") return Promise.resolve().then(() => runAskpassSync(args, env));
  return runAskpass(args, env);
}

/** What of Electron's `app` the start goes through. */
export type MainProcessApp = {
  requestSingleInstanceLock(additionalData: LaunchCommandLine): boolean;
  disableHardwareAcceleration(): void;
  readonly dock?: { hide(): void } | undefined;
  exit(code: number): void;
};

/**
 * How this process starts: `helper`, git running a helper — run, and the
 * process exits with its code; `first`, the app, holding the single-instance
 * lock; `later`, the app already running elsewhere, handed this command line
 * through the lock. Only `first` goes on to the app's windows.
 *
 * A helper start takes no lock (it is not the app, and must not be handed to
 * the running one as a launch), shows no Dock icon on macOS and starts no GPU
 * process: it draws nothing.
 */
export function startMainProcess(options: {
  app: MainProcessApp;
  commandLine: LaunchCommandLine;
  runtime: LaunchRuntime;
  helperDir: string;
  run: (call: HelperCall) => Promise<number>;
  /** Settles once what the helper wrote to stdout and stderr is out
   *  (`flushStdio` when not given). */
  flushOutput?: () => Promise<void>;
  platform?: NodeJS.Platform;
}): "helper" | "first" | "later" {
  const { app, commandLine, runtime, helperDir, run, platform } = options;
  const flushOutput = options.flushOutput ?? flushStdio;
  const call = helperCall(commandLine, runtime, helperDir, platform);
  if (call === null) return app.requestSingleInstanceLock(commandLine) ? "first" : "later";
  app.dock?.hide();
  app.disableHardwareAcceleration();
  // Exits once its output is out, so the askpass's line on stderr saying
  // why it gave up (#529) is not lost to an exit ahead of a pipe's write.
  void run(call)
    .catch(() => 1)
    .then((code) => flushOutput().then(() => app.exit(code)));
  return "helper";
}

/** Settles once everything written so far to `stream` is out: a stream
 *  calls back its writes in order, an empty one's last. */
function flushed(stream: NodeJS.WriteStream): Promise<void> {
  return new Promise((resolve) => {
    stream.write("", () => resolve());
  });
}

/** How long the exit waits for stdout and stderr: a stream whose handle
 *  goes nowhere must not keep git waiting on its helper. */
const FLUSH_LIMIT_MS = 1_000;

/** Settles once everything written so far to stdout and stderr is out, or
 *  after FLUSH_LIMIT_MS. */
export function flushStdio(): Promise<void> {
  return new Promise((resolve) => {
    const limit = setTimeout(resolve, FLUSH_LIMIT_MS);
    void Promise.all([flushed(process.stdout), flushed(process.stderr)]).then(() => {
      clearTimeout(limit);
      resolve();
    });
  });
}
