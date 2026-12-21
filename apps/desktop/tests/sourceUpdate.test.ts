import { describe, expect, it, vi } from "vitest";

import {
  createSourceUpdater,
  installedCopy,
  type ScriptResult,
  type SourceBuild,
  sourceBuildOf,
  scriptEnv
} from "@ging/desktop/sourceUpdate";

// A copy installed from a clone updating from it (ADR-0043): the stamp it is
// recognised by, where it is installed, the environment the install script
// runs in, and the updater that runs the script's check, prepare and apply,
// with a fake runner in place of the script.

const SOURCE: SourceBuild = {
  checkout: "/home/a/ging",
  commit: "a".repeat(40),
  node: "/home/a/.nvm/versions/node/v22.12.0/bin/node",
  pnpm: "/home/a/.nvm/versions/node/v22.12.0/lib/node_modules/pnpm/bin/pnpm.cjs",
  path: "/home/a/.local/share/pnpm:/usr/bin"
};

const ok = (answer: object, stderr = ""): ScriptResult => ({
  code: 0,
  stdout: `progress\n${JSON.stringify(answer)}\n`,
  stderr
});

function updater(...results: ScriptResult[]) {
  const run = vi.fn(async (_args: string[]) => results.shift()!);
  const startDetached = vi.fn(async (_args: string[]) => {});
  const quit = vi.fn();
  const logged: string[] = [];
  const made = createSourceUpdater({
    source: SOURCE,
    version: "0.12.0",
    target: "/Applications/GING.app",
    pid: 4242,
    run,
    startDetached,
    quit,
    log: (message) => logged.push(message)
  });
  return { made, run, startDetached, quit, logged };
}

describe("sourceBuildOf", () => {
  it("reads the stamp the install script writes", () => {
    expect(sourceBuildOf({ name: "ging", gingSource: SOURCE })).toEqual(SOURCE);
    expect(sourceBuildOf({ gingSource: { ...SOURCE, pnpm: undefined, path: 3 } })).toEqual({
      ...SOURCE,
      pnpm: null,
      path: null
    });
  });

  it.each([null, "x", {}, { gingSource: null }, { gingSource: { checkout: "/a", commit: "b" } }])(
    "is no source build for %j",
    (manifest) => {
      expect(sourceBuildOf(manifest)).toBeNull();
    }
  );
});

describe("installedCopy", () => {
  it("is the .app on macOS and the executable's folder elsewhere", () => {
    expect(installedCopy("darwin", "/Applications/GING.app/Contents/MacOS/GING")).toBe(
      "/Applications/GING.app"
    );
    expect(installedCopy("linux", "/home/a/.local/share/ging-source/ging")).toBe(
      "/home/a/.local/share/ging-source"
    );
  });
});

describe("scriptEnv", () => {
  it("puts the building node, git's folder and the building PATH first, and passes pnpm on", () => {
    const env = scriptEnv(
      SOURCE,
      { PATH: "/usr/bin:/bin", ELECTRON_RUN_AS_NODE: "1" },
      "/opt/git/bin/git",
      ":"
    );
    expect(env.PATH).toBe(
      "/home/a/.nvm/versions/node/v22.12.0/bin:/opt/git/bin:/home/a/.local/share/pnpm:/usr/bin:/usr/bin:/bin"
    );
    expect(env.npm_execpath).toBe(SOURCE.pnpm);
    expect(env).not.toHaveProperty("ELECTRON_RUN_AS_NODE");
  });

  it("keeps Windows' own spelling of Path, and a bare `git` adds no folder", () => {
    const env = scriptEnv(
      { ...SOURCE, pnpm: null, path: null },
      { Path: "C:\\Windows" },
      "git",
      ";"
    );
    expect(env.Path).toBe("/home/a/.nvm/versions/node/v22.12.0/bin;C:\\Windows");
    expect(env).not.toHaveProperty("PATH");
    expect(env).not.toHaveProperty("npm_execpath");
  });
});

describe("createSourceUpdater", () => {
  it("checks with the commit and version it was built at, and builds nothing when up to date", async () => {
    const { made, run } = updater(ok({ channel: "main", available: false, label: "main@aaaaaaa" }));
    const result = await made.checkForUpdates();
    expect(run).toHaveBeenCalledWith(["check", "--commit", SOURCE.commit, "--version", "0.12.0"]);
    expect(result).toEqual({ isUpdateAvailable: false, updateInfo: { version: "main@aaaaaaa" } });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("builds a newer version in the background, then installs it on Restart Now", async () => {
    const { made, run, startDetached, quit } = updater(
      ok({ channel: "release", available: true, label: "0.13.0" }),
      ok({ label: "0.13.0", commit: "b".repeat(40) })
    );
    const result = await made.checkForUpdates();
    expect(result?.updateInfo.version).toBe("0.13.0");
    await result?.downloadPromise;
    expect(run).toHaveBeenLastCalledWith(["prepare"]);

    made.quitAndInstall(true, true);
    expect(startDetached).toHaveBeenCalledWith([
      "apply",
      "--target",
      "/Applications/GING.app",
      "--pid",
      "4242",
      "--relaunch"
    ]);
    expect(quit).toHaveBeenCalledTimes(1);
    // The quit that follows starts no second install.
    made.quitting();
    expect(startDetached).toHaveBeenCalledTimes(1);
  });

  it("installs a version built on Later as GING quits, without starting it again", async () => {
    const { made, startDetached } = updater(
      ok({ channel: "main", available: true, label: "main@bbbbbbb" }),
      ok({ label: "main@bbbbbbb", commit: "b".repeat(40) })
    );
    await (
      await made.checkForUpdates()
    )?.downloadPromise;
    made.quitting();
    expect(startDetached).toHaveBeenCalledWith([
      "apply",
      "--target",
      "/Applications/GING.app",
      "--pid",
      "4242"
    ]);
  });

  it("installs nothing on quit when nothing was built", async () => {
    const { made, startDetached, quit } = updater();
    made.quitting();
    made.quitAndInstall(true, true);
    expect(startDetached).not.toHaveBeenCalled();
    expect(quit).not.toHaveBeenCalled();
  });

  it("fails with what the script said", async () => {
    const { made } = updater(ok({ channel: "main", available: true, label: "main@bbbbbbb" }), {
      code: 1,
      stdout: "",
      stderr: "▸ Moving the clone\n\n✖ /home/a/ging has uncommitted changes.\n"
    });
    const result = await made.checkForUpdates();
    await expect(result?.downloadPromise).rejects.toThrow("/home/a/ging has uncommitted changes.");
  });

  it("fails a check the script could not answer", async () => {
    const { made } = updater({ code: 1, stdout: "", stderr: "✖ origin has no vX.Y.Z tag\n" });
    await expect(made.checkForUpdates()).rejects.toThrow("origin has no vX.Y.Z tag");
  });
});
