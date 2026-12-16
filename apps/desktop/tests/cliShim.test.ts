import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { CLI_SWITCH, cliLaunchArgs, type Spawn, startDetached } from "@ging/desktop/cliShim";

// The `ging` command (#710): the shim script starts the app's executable with
// CLI_SWITCH first; the app, seeing it, starts itself again, detached, with
// the arguments `cliLaunchArgs` makes, and exits.

const EXE = path.resolve("/opt/GING/ging");
const WORK = path.resolve("/home/me/work");

/** What a packaged build's shim invocation starts the app with: `args` as
 *  typed after `ging`, run in `cwd`. */
const shim = (args: string[], cwd = WORK) =>
  cliLaunchArgs({ argv: [EXE, CLI_SWITCH, ...args], workingDirectory: cwd }, { defaultApp: false });

describe("cliLaunchArgs", () => {
  it("opens the working directory when given no arguments", () => {
    expect(shim([])).toEqual([path.resolve("/home/me/work")]);
  });

  it("makes a relative path absolute, from the working directory", () => {
    expect(shim(["repo"])).toEqual([path.resolve("/home/me/work/repo")]);
    expect(shim(["../other"])).toEqual([path.resolve("/home/me/other")]);
    expect(shim(["."])).toEqual([path.resolve("/home/me/work")]);
  });

  it("keeps an absolute path as it is", () => {
    const repo = path.resolve("/srv/repos/ging");
    expect(shim([repo])).toEqual([repo]);
  });

  it("hands every switch on as it is, in place", () => {
    expect(shim(["--user-data-dir=/tmp/u", "repo", "--lang=en-US"])).toEqual([
      "--user-data-dir=/tmp/u",
      path.resolve("/home/me/work/repo"),
      "--lang=en-US"
    ]);
  });

  it("opens the working directory when given switches only", () => {
    expect(shim(["--user-data-dir=/tmp/u"])).toEqual([
      "--user-data-dir=/tmp/u",
      path.resolve("/home/me/work")
    ]);
  });

  it("makes --repo's path absolute as any other path", () => {
    expect(shim(["--repo", "repo"])).toEqual(["--repo", path.resolve("/home/me/work/repo")]);
  });

  it("keeps paths with spaces and non-ASCII letters whole", () => {
    expect(shim(["my repo"])).toEqual([path.resolve("/home/me/work/my repo")]);
    expect(shim(["專案 ü/倉庫"])).toEqual([path.resolve("/home/me/work/專案 ü/倉庫")]);
    expect(shim([], path.resolve("/home/me/工作 區"))).toEqual([path.resolve("/home/me/工作 區")]);
  });

  it("hands on every path given, leaving the app to refuse more than one", () => {
    expect(shim(["a", "b"])).toEqual([
      path.resolve("/home/me/work/a"),
      path.resolve("/home/me/work/b")
    ]);
  });

  it("is null for a launch that is not the shim's", () => {
    expect(
      cliLaunchArgs({ argv: [EXE, "repo"], workingDirectory: WORK }, { defaultApp: false })
    ).toBeNull();
    expect(
      cliLaunchArgs({ argv: [EXE], workingDirectory: WORK }, { defaultApp: false })
    ).toBeNull();
    // Only first: anywhere else it is an argument like any other.
    expect(
      cliLaunchArgs(
        { argv: [EXE, "repo", CLI_SWITCH], workingDirectory: WORK },
        { defaultApp: false }
      )
    ).toBeNull();
  });

  // git's helpers start the app with their script first (helperMode.ts,
  // ADR-0039): never the shim's launch, so the helper mode still sees them.
  it("is null for git starting one of the app's helpers", () => {
    const script = path.resolve("/opt/GING/resources/app/out/askpassMain.js");
    const prompt = "Username for 'https://example.com': ";
    expect(
      cliLaunchArgs(
        { argv: [EXE, "--no-sandbox", script, prompt], workingDirectory: WORK },
        { defaultApp: false }
      )
    ).toBeNull();
    const electron = path.resolve("/repo/node_modules/electron/dist/electron");
    expect(
      cliLaunchArgs(
        {
          argv: [electron, path.resolve("/repo/apps/desktop"), script, prompt],
          workingDirectory: WORK
        },
        { defaultApp: true }
      )
    ).toBeNull();
  });

  it("keeps the runtime's switches and the app's path, absolute, in an unpackaged build", () => {
    const electron = path.resolve("/repo/node_modules/electron/dist/electron");
    const argv = [electron, "--inspect=0", "apps/desktop", CLI_SWITCH, "repo"];
    expect(
      cliLaunchArgs({ argv, workingDirectory: path.resolve("/repo") }, { defaultApp: true })
    ).toEqual(["--inspect=0", path.resolve("/repo/apps/desktop"), path.resolve("/repo/repo")]);
  });
});

/** A child process as `spawn` hands one back, that says it started or failed
 *  when told to. */
function fakeChild() {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  const spawn = vi.fn<Spawn>(() => child as unknown as ReturnType<Spawn>);
  return { child, spawn };
}

describe("startDetached", () => {
  it("starts the app detached from the terminal, without its stdio, and lets it go", async () => {
    const { child, spawn } = fakeChild();
    const started = startDetached(spawn, EXE, ["--lang=en-US", "/r"], WORK);
    child.emit("spawn");
    await expect(started).resolves.toBeUndefined();
    expect(spawn).toHaveBeenCalledWith(EXE, ["--lang=en-US", "/r"], {
      cwd: WORK,
      detached: true,
      stdio: "ignore"
    });
    expect(child.unref).toHaveBeenCalled();
  });

  it("fails when the app cannot be started", async () => {
    const { child, spawn } = fakeChild();
    const started = startDetached(spawn, EXE, [], WORK);
    child.emit("error", new Error("spawn EACCES"));
    await expect(started).rejects.toThrow("spawn EACCES");
  });
});

// The shim script itself (build-resources/cli/ging), run as a terminal runs
// it — through the link the installers make — with a stand-in for the app's
// executable that writes down the arguments it was given. Not on Windows,
// whose ging.cmd runs only in the installer smoke (desktop-release.yml).
describe.skipIf(process.platform === "win32")("the ging script", () => {
  const SCRIPT = path.resolve(__dirname, "../build-resources/cli/ging");

  /** The app as the installers lay it out on this platform, the script in
   *  its resources/bin, and a link to it elsewhere; run `ging args` in
   *  `cwd` through the link and answer what the executable was given. */
  function runThroughLink(args: string[], linkTarget: "absolute" | "relative") {
    const root = mkdtempSync(path.join(os.tmpdir(), "ging-shim-"));
    try {
      const contents =
        process.platform === "darwin" ? path.join(root, "GING.app", "Contents") : root;
      const bin = path.join(
        contents,
        process.platform === "darwin" ? "Resources" : "resources",
        "bin"
      );
      const exe =
        process.platform === "darwin"
          ? path.join(contents, "MacOS", "GING")
          : path.join(root, "ging");
      mkdirSync(bin, { recursive: true });
      mkdirSync(path.dirname(exe), { recursive: true });
      copyFileSync(SCRIPT, path.join(bin, "ging"));
      chmodSync(path.join(bin, "ging"), 0o755);
      const written = path.join(root, "args");
      writeFileSync(exe, `#!/bin/sh\nfor a in "$@"; do printf '%s\\0' "$a"; done > "$ARGS_OUT"\n`);
      chmodSync(exe, 0o755);
      const linkDir = path.join(root, "usr", "bin");
      mkdirSync(linkDir, { recursive: true });
      const link = path.join(linkDir, "ging");
      const target = path.join(bin, "ging");
      symlinkSync(linkTarget === "absolute" ? target : path.relative(linkDir, target), link);
      const cwd = path.join(root, "工作 區");
      mkdirSync(cwd);
      execFileSync(link, args, { cwd, env: { ...process.env, ARGS_OUT: written } });
      return readFileSync(written, "utf8").split("\0").slice(0, -1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it("hands its arguments to the app's executable after the switch, each whole", () => {
    const args = ["--user-data-dir=/tmp/u x", "my repo", "專案 ü", "a\"b'c$d"];
    expect(runThroughLink(args, "absolute")).toEqual([CLI_SWITCH, ...args]);
  });

  it("finds the executable through a relative link, and hands on no arguments as none", () => {
    expect(runThroughLink([], "relative")).toEqual([CLI_SWITCH]);
  });
});
