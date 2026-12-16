import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  cliInstallMessage,
  elevatedLinkScript,
  type ExecFile,
  installCliCommand,
  osascriptElevate
} from "@ging/desktop/cliInstall";

// macOS's Install 'ging' Command in PATH (#710): a link named ging in the
// target folder — /usr/local/bin in the app, a scratch folder here — to the
// shim in the app's resources. Linking needs no Electron, so it runs here
// against the real file system; the administrator prompt is a stand-in.

// Not on Windows, which has no such command; and not as root, whom no folder
// refuses.
const isWindows = process.platform === "win32";
const skipped = isWindows || process.getuid?.() === 0;

let scratch: string;
let shim: string;
let target: string;

beforeEach(() => {
  scratch = mkdtempSync(path.join(os.tmpdir(), "ging-cli-install-"));
  shim = path.join(scratch, "GING.app", "Contents", "Resources", "bin", "ging");
  mkdirSync(path.dirname(shim), { recursive: true });
  writeFileSync(shim, "#!/bin/sh\n");
  target = path.join(scratch, "usr", "local", "bin");
  mkdirSync(target, { recursive: true });
});

afterEach(() => {
  if (!isWindows) chmodSync(target, 0o755);
  rmSync(scratch, { recursive: true, force: true });
});

/** A prompt that must not be shown. */
const noPrompt = () => vi.fn(() => Promise.reject(new Error("asked for no reason")));

describe.skipIf(skipped)("installCliCommand", () => {
  it("links ging in the target folder to the shim", async () => {
    const elevate = noPrompt();
    const result = await installCliCommand({ shim, targetDir: target, elevate });
    const link = path.join(target, "ging");
    expect(result).toEqual({ kind: "installed", link });
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe(shim);
    expect(elevate).not.toHaveBeenCalled();
  });

  it("does it again as a no-op: the link is there already", async () => {
    const elevate = noPrompt();
    await installCliCommand({ shim, targetDir: target, elevate });
    const again = await installCliCommand({ shim, targetDir: target, elevate });
    const link = path.join(target, "ging");
    expect(again).toEqual({ kind: "alreadyInstalled", link });
    expect(readlinkSync(link)).toBe(shim);
    expect(elevate).not.toHaveBeenCalled();
  });

  it("takes a relative link to the shim as installed", async () => {
    const link = path.join(target, "ging");
    symlinkSync(path.relative(target, shim), link);
    expect(await installCliCommand({ shim, targetDir: target, elevate: noPrompt() })).toEqual({
      kind: "alreadyInstalled",
      link
    });
  });

  it("leaves a link to something else as it is, and says where it points", async () => {
    const other = path.join(scratch, "other-ging");
    const link = path.join(target, "ging");
    symlinkSync(other, link);
    const elevate = noPrompt();
    expect(await installCliCommand({ shim, targetDir: target, elevate })).toEqual({
      kind: "occupied",
      link,
      pointsTo: other
    });
    expect(readlinkSync(link)).toBe(other);
    expect(elevate).not.toHaveBeenCalled();
  });

  it("leaves a file of that name as it is", async () => {
    const link = path.join(target, "ging");
    writeFileSync(link, "someone else's\n");
    expect(await installCliCommand({ shim, targetDir: target, elevate: noPrompt() })).toEqual({
      kind: "occupied",
      link,
      pointsTo: null
    });
    expect(lstatSync(link).isSymbolicLink()).toBe(false);
  });

  it("asks for an administrator's rights where the folder is not writable, and links there", async () => {
    chmodSync(target, 0o555);
    const link = path.join(target, "ging");
    // The prompt granted: the script runs as root would, here as ourselves.
    const elevate = vi.fn((script: string) => {
      chmodSync(target, 0o755);
      symlinkSync(shim, link);
      return Promise.resolve<"done" | "cancelled">(
        script === elevatedLinkScript(shim, target) ? "done" : "cancelled"
      );
    });
    expect(await installCliCommand({ shim, targetDir: target, elevate })).toEqual({
      kind: "installed",
      link
    });
    expect(elevate).toHaveBeenCalledTimes(1);
    expect(readlinkSync(link)).toBe(shim);
  });

  it("asks too where the folder is not there yet", async () => {
    const missing = path.join(scratch, "opt", "bin");
    const elevate = vi.fn(() => {
      mkdirSync(missing, { recursive: true });
      symlinkSync(shim, path.join(missing, "ging"));
      return Promise.resolve("done" as const);
    });
    // Created by the script, not before it: a folder in /usr/local is root's.
    expect(await installCliCommand({ shim, targetDir: missing, elevate })).toEqual({
      kind: "installed",
      link: path.join(missing, "ging")
    });
    expect(elevate).toHaveBeenCalledWith(elevatedLinkScript(shim, missing));
  });

  it("installs nothing when the prompt is declined", async () => {
    chmodSync(target, 0o555);
    const elevate = vi.fn(() => Promise.resolve("cancelled" as const));
    expect(await installCliCommand({ shim, targetDir: target, elevate })).toEqual({
      kind: "cancelled"
    });
  });

  it("fails when the link is not there after the prompt", async () => {
    chmodSync(target, 0o555);
    const elevate = vi.fn(() => Promise.reject(new Error("ln: Operation not permitted")));
    expect(await installCliCommand({ shim, targetDir: target, elevate })).toEqual({
      kind: "failed",
      link: path.join(target, "ging"),
      reason: "Error: ln: Operation not permitted"
    });
  });

  it("fails, linking nothing, when the app has no shim", async () => {
    rmSync(shim);
    const result = await installCliCommand({ shim, targetDir: target, elevate: noPrompt() });
    expect(result).toEqual({
      kind: "failed",
      link: path.join(target, "ging"),
      reason: `no shim at ${shim}`
    });
    expect(() => lstatSync(path.join(target, "ging"))).toThrow();
  });
});

describe("elevatedLinkScript", () => {
  it("quotes each path for the shell, whatever is in it", () => {
    expect(elevatedLinkScript("/Apps/G I N G's.app/ging", "/usr/local/bin")).toBe(
      "/bin/mkdir -p '/usr/local/bin' && /bin/ln -s '/Apps/G I N G'\\''s.app/ging' '/usr/local/bin/ging'"
    );
  });
});

describe("osascriptElevate", () => {
  /** An execFile that answers as osascript would, and the calls it had. */
  function fakeExecFile(error: Error | null, stderr = "") {
    const calls: [string, string[]][] = [];
    const execFile: ExecFile = (file, args, callback) => {
      calls.push([file, args]);
      callback(error, "", stderr);
    };
    return { execFile, calls };
  }

  it("runs the script with an administrator's rights, as an AppleScript string", async () => {
    const { execFile, calls } = fakeExecFile(null);
    await expect(osascriptElevate(execFile)(`/bin/ln -s '/A "B"\\C' x`)).resolves.toBe("done");
    expect(calls).toEqual([
      [
        "/usr/bin/osascript",
        ["-e", `do shell script "/bin/ln -s '/A \\"B\\"\\\\C' x" with administrator privileges`]
      ]
    ]);
  });

  it("is cancelled when the user cancels the prompt", async () => {
    const { execFile } = fakeExecFile(
      new Error("Command failed"),
      "0:5: execution error: User canceled. (-128)\n"
    );
    await expect(osascriptElevate(execFile)("true")).resolves.toBe("cancelled");
  });

  it("fails with what osascript said otherwise", async () => {
    const { execFile } = fakeExecFile(
      new Error("Command failed"),
      "0:5: execution error: ln: /usr/local/bin/ging: File exists (1)\n"
    );
    await expect(osascriptElevate(execFile)("true")).rejects.toThrow(
      "0:5: execution error: ln: /usr/local/bin/ging: File exists (1)"
    );
  });
});

describe("cliInstallMessage", () => {
  const l10n = { t: (key: string, ...args: unknown[]) => `<${key}>${args.join("|")}` };

  it("says the command is there, wherever it was before", () => {
    expect(cliInstallMessage({ kind: "installed", link: "/usr/local/bin/ging" }, l10n)).toEqual({
      type: "info",
      message: "<desktop.cli.installed>/usr/local/bin/ging"
    });
    expect(
      cliInstallMessage({ kind: "alreadyInstalled", link: "/usr/local/bin/ging" }, l10n)
    ).toEqual({ type: "info", message: "<desktop.cli.installed>/usr/local/bin/ging" });
  });

  it("says what was left in place, and where it points", () => {
    expect(
      cliInstallMessage({ kind: "occupied", link: "/usr/local/bin/ging", pointsTo: "/x" }, l10n)
    ).toEqual({
      type: "warning",
      message: "<desktop.cli.occupied>/usr/local/bin/ging",
      detail: "<desktop.cli.occupiedPointsTo>/x"
    });
    expect(
      cliInstallMessage({ kind: "occupied", link: "/usr/local/bin/ging", pointsTo: null }, l10n)
    ).toEqual({ type: "warning", message: "<desktop.cli.occupied>/usr/local/bin/ging" });
  });

  it("says why it failed", () => {
    expect(
      cliInstallMessage({ kind: "failed", link: "/usr/local/bin/ging", reason: "boom" }, l10n)
    ).toEqual({
      type: "error",
      message: "<desktop.cli.failed>/usr/local/bin/ging",
      detail: "boom"
    });
  });

  it("says nothing when the user declined", () => {
    expect(cliInstallMessage({ kind: "cancelled" }, l10n)).toBeNull();
  });
});
