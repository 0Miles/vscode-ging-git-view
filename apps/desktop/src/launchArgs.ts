import path from "node:path";

/** What a launch asks the app to do: open `repo`, or nothing. `ignored` is
 *  every argument the app did not take, in the order given, for the log. */
export type LaunchRequest = { repo: string | null; ignored: string[] };

/**
 * A launch's command line as its own process saw it, and where it was started.
 *
 * A later launch hands its own to the running instance through the
 * single-instance lock's `additionalData`. The command line Electron forwards
 * beside it is no use: Chromium moves every switch ahead of the positional
 * arguments and adds its own, so `--repo <path>` arrives as
 * `--repo … <app> <path>` and a switch can no longer be told from the runtime's
 * (seen on Windows, Electron 45; #386).
 */
export type LaunchCommandLine = { argv: string[]; workingDirectory: string };

const REPO_SWITCH = "--repo";

/**
 * How the app is being run. `defaultApp` is Electron's `process.defaultApp`:
 * an unpackaged build, run as `electron [switches] <app> [args]`. There the
 * runtime's switches and the app's path come first and are not the user's, so
 * they are skipped without being reported. A packaged build's arguments start
 * right after the executable.
 */
export type LaunchRuntime = { defaultApp: boolean };

/** One argument, or `--repo` with its path, and the repository it names:
 *  `at` is where that path is in the command line. */
type Claim = { tokens: string[]; repo: string | null; at: number };

/** Where the user's arguments start in `argv`, and, in an unpackaged build,
 *  where the app's path is (-1 when there is none, or in a packaged build). */
function userArgs(argv: string[], { defaultApp }: LaunchRuntime): { start: number; app: number } {
  if (!defaultApp) return { start: 1, app: -1 };
  // The runtime's switches, then the app's path, then the user's arguments.
  const app = argv.findIndex((arg, i) => i > 0 && !isSwitch(arg));
  return app === -1 ? { start: argv.length, app } : { start: app + 1, app };
}

/** The user's arguments in `argv`: after the executable, and in an
 *  unpackaged build after the runtime's switches and the app's path. */
export function userArguments(argv: string[], runtime: LaunchRuntime): string[] {
  return argv.slice(userArgs(argv, runtime).start);
}

/** What an unpackaged build was started with as its app (`electron <app>`),
 *  taken from its working directory; null in a packaged build, or when there
 *  is none. */
export function appArgument(
  { argv, workingDirectory }: LaunchCommandLine,
  runtime: LaunchRuntime
): string | null {
  const { app } = userArgs(argv, runtime);
  return app === -1 ? null : path.resolve(workingDirectory, argv[app]);
}

/** Each of the user's arguments once, in order, with the repository it would
 *  open, if any; and the one claim taken, when exactly one names one. */
function readClaims(argv: string[], runtime: LaunchRuntime) {
  const claims: Claim[] = [];
  for (let i = userArgs(argv, runtime).start; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === REPO_SWITCH && i + 1 < argv.length && !isSwitch(argv[i + 1])) {
      claims.push({ tokens: [arg, argv[i + 1]], repo: argv[i + 1], at: i + 1 });
      i++;
    } else {
      claims.push({ tokens: [arg], repo: isSwitch(arg) ? null : arg, at: i });
    }
  }
  const naming = claims.filter((c): c is Claim & { repo: string } => c.repo !== null);
  return { claims, taken: naming.length === 1 ? naming[0] : null };
}

/**
 * Read a command line down to the one thing it may ask for: a repository, as
 * `--repo <path>` or a single positional argument. A relative path is taken
 * from the launch's own working directory.
 *
 * Anything else is ignored and reported, and so is a command line naming more
 * than one repository: that is not a user being ambiguous but something else
 * launching the app. With the RunAsNode fuse off, git running the askpass or
 * sequence editor helper starts the app itself, with the helper's script and
 * the prompt (`Username for '…'`) or the todo file as arguments (#386); the
 * main process tells those apart before it gets here (helperMode.ts,
 * ADR-0039), and any that reach a later launch are reported as above. Whether
 * the path is a repository is not decided here (#388).
 */
export function parseLaunchArgs(
  { argv, workingDirectory }: LaunchCommandLine,
  runtime: LaunchRuntime
): LaunchRequest {
  const { claims, taken } = readClaims(argv, runtime);
  return {
    repo: taken === null ? null : path.resolve(workingDirectory, taken.repo),
    ignored: claims.filter((c) => c !== taken).flatMap((c) => c.tokens)
  };
}

/** What a later launch forwarded, when it is a {@link LaunchCommandLine};
 *  `null` otherwise (a build that forwards nothing, or something else
 *  entirely). */
export function forwardedCommandLine(data: unknown): LaunchCommandLine | null {
  if (typeof data !== "object" || data === null) return null;
  const { argv, workingDirectory } = data as Partial<Record<keyof LaunchCommandLine, unknown>>;
  if (!Array.isArray(argv) || !argv.every((arg) => typeof arg === "string")) return null;
  if (typeof workingDirectory !== "string") return null;
  return { argv, workingDirectory };
}

/** Read what a later launch forwarded; `null` when the data is not a
 *  {@link LaunchCommandLine}. */
export function parseForwardedLaunch(data: unknown, runtime: LaunchRuntime): LaunchRequest | null {
  const commandLine = forwardedCommandLine(data);
  return commandLine === null ? null : parseLaunchArgs(commandLine, runtime);
}

/**
 * The arguments for Electron's `app.relaunch` that start the app as
 * `commandLine` asked (#539): a launch that came while the app was quitting,
 * started again once it has gone. Its own arguments, after its executable,
 * with the repository it names — and in an unpackaged build the app's path —
 * taken from its own working directory: the new process starts in this one's.
 */
export function relaunchArgs(commandLine: LaunchCommandLine, runtime: LaunchRuntime): string[] {
  const { argv, workingDirectory } = commandLine;
  const args = [...argv];
  const { app } = userArgs(argv, runtime);
  if (app !== -1) args[app] = path.resolve(workingDirectory, argv[app]);
  const { taken } = readClaims(argv, runtime);
  if (taken !== null) args[taken.at] = path.resolve(workingDirectory, taken.repo);
  return args.slice(1);
}

/**
 * The arguments for Electron's `app.relaunch` that start the app as a launch
 * naming no repository would (#595): `commandLine`'s, less every argument
 * that names one — `--repo` with its path, and each positional argument — so
 * the app restores the Tabs it left. Its other switches are kept, and in an
 * unpackaged build the runtime's and the app's path, taken from its working
 * directory. For a relaunch with no command line of its own to go by: given
 * none, `app.relaunch` takes this process's, repository and all.
 */
export function relaunchArgsNamingNoRepo(
  commandLine: LaunchCommandLine,
  runtime: LaunchRuntime
): string[] {
  const { argv, workingDirectory } = commandLine;
  const { start, app } = userArgs(argv, runtime);
  const args = argv.slice(0, start);
  if (app !== -1) args[app] = path.resolve(workingDirectory, argv[app]);
  const { claims } = readClaims(argv, runtime);
  for (const { tokens } of claims) {
    if (tokens.length === 1 && isSwitch(tokens[0]) && tokens[0] !== REPO_SWITCH) {
      args.push(tokens[0]);
    }
  }
  return args.slice(1);
}

function isSwitch(arg: string): boolean {
  return arg.startsWith("-");
}
