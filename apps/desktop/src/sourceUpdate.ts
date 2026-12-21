/* A copy of GING installed from a clone (scripts/desktop-install.js,
 * ADR-0043) updating itself from that clone, much as a released copy updates
 * from the GitHub Releases (ADR-0040): it is electron-updater's `Updater` as
 * far as the update controller (updates.ts) uses one, so the timing, the
 * questions and the log are the same.
 *
 * - Looking: the script's `check`, which follows the clone's channel —
 *   origin's main, or its newest release tag (`ging.updateChannel`).
 * - "Downloading": the script's `prepare`, which moves the clone there and
 *   builds the app, in the background.
 * - Installing: the script's `apply`, started detached as GING quits; it
 *   waits for this process to end, replaces the installed copy and, for
 *   Restart Now, starts it again.
 *
 * The script runs with the node and pnpm that installed the app, stamped in
 * its package.json (`gingSource`): an app started from the desktop has no
 * shell's PATH. Kept apart from Electron, so vitest drives it with a fake
 * runner (ADR-0032). */

import fs from "node:fs";
import path from "node:path";

import type { Updater } from "./updates";

/** What the install script stamps into the app's package.json. */
export type SourceBuild = {
  /** The clone it was built from. */
  checkout: string;
  /** The commit it was built at. */
  commit: string;
  /** The node that built it, which runs the script. */
  node: string;
  /** pnpm as the script was run with it (`npm_execpath`), or null. */
  pnpm: string | null;
  /** The PATH of the terminal it was built in, or null. */
  path: string | null;
};

/** `gingSource` of an app's package.json, or null for a copy not installed
 *  from a clone. */
export function sourceBuildOf(manifest: unknown): SourceBuild | null {
  if (typeof manifest !== "object" || manifest === null) return null;
  const stamp = (manifest as { gingSource?: unknown }).gingSource;
  if (typeof stamp !== "object" || stamp === null) return null;
  const { checkout, commit, node, pnpm, path: built } = stamp as Record<string, unknown>;
  if (typeof checkout !== "string" || typeof commit !== "string" || typeof node !== "string") {
    return null;
  }
  return {
    checkout,
    commit,
    node,
    pnpm: typeof pnpm === "string" ? pnpm : null,
    path: typeof built === "string" ? built : null
  };
}

/** The stamp of the app at `appPath` (`app.getAppPath()`), or null. */
export function readSourceBuild(appPath: string): SourceBuild | null {
  try {
    return sourceBuildOf(JSON.parse(fs.readFileSync(path.join(appPath, "package.json"), "utf8")));
  } catch {
    return null;
  }
}

/** The installed copy the running executable is part of: the .app on macOS,
 *  the executable's folder elsewhere. */
export function installedCopy(platform: NodeJS.Platform, execPath: string): string {
  return platform === "darwin" ? path.resolve(execPath, "..", "..", "..") : path.dirname(execPath);
}

/** The script's path in the clone. */
export function installScript(source: SourceBuild): string {
  return path.join(source.checkout, "scripts", "desktop-install.js");
}

/** The environment the script runs in: on the PATH the node that built the
 *  app first (pnpm's hooks run `node`), then git's folder where GING was given
 *  one, then the PATH of the terminal it was built in (electron-builder runs
 *  `pnpm`), then the app's own; and pnpm as the script was run with it. */
export function scriptEnv(
  source: SourceBuild,
  env: Readonly<Record<string, string | undefined>>,
  gitPath: string,
  delimiter: string
): Record<string, string | undefined> {
  const dirs = [path.dirname(source.node)];
  if (path.isAbsolute(gitPath)) dirs.push(path.dirname(gitPath));
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const next: Record<string, string | undefined> = { ...env };
  next[pathKey] = [...dirs, source.path ?? "", env[pathKey] ?? ""]
    .filter((dir) => dir !== "")
    .join(delimiter);
  if (source.pnpm !== null) next.npm_execpath = source.pnpm;
  // The app's own Electron variables are not the build's.
  delete next.ELECTRON_RUN_AS_NODE;
  return next;
}

/** What running the script returned. */
export type ScriptResult = { code: number; stdout: string; stderr: string };

export type SourceUpdaterDeps = {
  source: SourceBuild;
  /** `app.getVersion()`. */
  version: string;
  /** Where this copy is installed (`installedCopy`). */
  target: string;
  /** This process, which `apply` waits for. */
  pid: number;
  /** Runs the script with `args`, to its end. */
  run(args: string[]): Promise<ScriptResult>;
  /** Starts the script with `args` detached: it outlives the app. */
  startDetached(args: string[]): Promise<void>;
  /** Quits the app. */
  quit(): void;
  log(message: string): void;
};

export type SourceUpdater = Updater & {
  /** GING is quitting: a version built installs now, unless it already is. */
  quitting(): void;
};

/** The last line of `stdout` that is a JSON object. */
function answer(stdout: string): Record<string, unknown> {
  const line = stdout
    .split("\n")
    .map((it) => it.trim())
    .findLast((it) => it.startsWith("{"));
  if (line === undefined) throw new Error("the install script gave no answer");
  return JSON.parse(line) as Record<string, unknown>;
}

/** The end of what the script said, for a failure's reason. */
function said(result: ScriptResult): string {
  const lines = (result.stderr || result.stdout).trim().split("\n");
  const failure = lines.findLast((line) => line.startsWith("✖"));
  return (failure ?? lines.slice(-5).join("\n")).replace(/^✖\s*/, "");
}

export function createSourceUpdater(deps: SourceUpdaterDeps): SourceUpdater {
  const { source, version, target, pid, run, startDetached, quit, log } = deps;
  /** The version built, waiting for `apply`. */
  let built: string | null = null;
  let applying = false;

  const runOrThrow = async (args: string[]) => {
    const result = await run(args);
    if (result.code !== 0) throw new Error(said(result));
    return answer(result.stdout);
  };

  const apply = (relaunch: boolean) => {
    if (applying) return;
    applying = true;
    log(`source update: installing ${built} at ${target}${relaunch ? ", then restarting" : ""}`);
    void startDetached([
      "apply",
      "--target",
      target,
      "--pid",
      String(pid),
      ...(relaunch ? ["--relaunch"] : [])
    ]).catch((e: unknown) => {
      log(`source update: the install could not start: ${e instanceof Error ? e.message : e}`);
    });
  };

  const updater: SourceUpdater = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    logger: null,

    async checkForUpdates() {
      const found = await runOrThrow(["check", "--commit", source.commit, "--version", version]);
      const label = String(found.label);
      log(`source update: ${String(found.channel)} has ${label}`);
      if (found.available !== true) {
        return { isUpdateAvailable: false, updateInfo: { version: label } };
      }
      const downloadPromise = updater.autoDownload
        ? runOrThrow(["prepare"]).then((made) => {
            built = String(made.label);
            log(`source update: ${built} built in ${source.checkout}`);
            return [built];
          })
        : null;
      return { isUpdateAvailable: true, updateInfo: { version: label }, downloadPromise };
    },

    quitAndInstall(_isSilent, isForceRunAfter = false) {
      if (built === null) return;
      apply(isForceRunAfter);
      quit();
    },

    quitting() {
      if (built !== null && updater.autoInstallOnAppQuit) apply(false);
    }
  };
  return updater;
}
