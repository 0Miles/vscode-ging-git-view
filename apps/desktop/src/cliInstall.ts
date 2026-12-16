/* macOS's Install 'ging' Command in PATH (#710): the app menu's entry that
 * puts the `ging` command (cliShim.ts) on the terminal's PATH, as a link
 * named `ging` in /usr/local/bin to the shim inside the app. The .deb and the
 * Windows installer put it there themselves; a macOS app has no installer.
 *
 * The folder is the caller's to name, so the tests link in a scratch one.
 * Where it is not writable — /usr/local/bin is root's, and on a new Apple
 * silicon Mac not there at all — the link is made by a shell script run with
 * an administrator's rights, asked for in the system's own prompt. A `ging`
 * already there that is not this link is left as it is and reported: it may
 * be another app's, or another copy of GING's. */

import type { ExecFileException } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";

import type { L10n } from "@ging/core/host/ports";

/** The command's name, and so the link's. */
export const CLI_NAME = "ging";

/** Where the app menu's entry links the command. */
export const CLI_TARGET_DIR = "/usr/local/bin";

export type CliInstallResult =
  /** The link is there now, made by this install or by an earlier one. */
  | { kind: "installed" | "alreadyInstalled"; link: string }
  /** Something else has the name: a link to `pointsTo`, as it reads, or —
   *  `null` — no link at all. Left as it is. */
  | { kind: "occupied"; link: string; pointsTo: string | null }
  /** The administrator prompt was declined. */
  | { kind: "cancelled" }
  | { kind: "failed"; link: string; reason: string };

/** Run `script` with an administrator's rights, asking for them first:
 *  `cancelled` when the user declines; rejected when it fails. */
export type Elevate = (script: string) => Promise<"done" | "cancelled">;

type InstallOptions = {
  /** The shim in the app's resources. */
  shim: string;
  /** The folder on the PATH to link it in. */
  targetDir: string;
  elevate: Elevate;
};

/** `text` as one word for the shell, whatever is in it. */
function shellQuote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/** The shell script that links `shim` in `targetDir`, making the folder
 *  first: what runs with an administrator's rights. `ln` without `-f`, so a
 *  `ging` that appeared meanwhile is not replaced. A POSIX shell's script,
 *  run only on macOS, so the link is joined with `/` whatever platform
 *  builds it. */
export function elevatedLinkScript(shim: string, targetDir: string): string {
  const link = path.posix.join(targetDir, CLI_NAME);
  return `/bin/mkdir -p ${shellQuote(targetDir)} && /bin/ln -s ${shellQuote(shim)} ${shellQuote(link)}`;
}

/** What is at `link` already, as a result; `null` when nothing is. */
async function alreadyThere(link: string, shim: string): Promise<CliInstallResult | null> {
  let stat;
  try {
    stat = await fs.lstat(link);
  } catch {
    return null;
  }
  if (!stat.isSymbolicLink()) return { kind: "occupied", link, pointsTo: null };
  const pointsTo = await fs.readlink(link);
  return path.resolve(path.dirname(link), pointsTo) === shim
    ? { kind: "alreadyInstalled", link }
    : { kind: "occupied", link, pointsTo };
}

/** Whether linking failed for want of rights or of the folder: what an
 *  administrator's script can do. */
function needsAdministrator(e: unknown): boolean {
  const code = (e as NodeJS.ErrnoException).code;
  return code === "EACCES" || code === "EPERM" || code === "ENOENT";
}

/** Link `ging` in `targetDir` to `shim`, unless something has the name. */
export async function installCliCommand({
  shim,
  targetDir,
  elevate
}: InstallOptions): Promise<CliInstallResult> {
  const link = path.join(targetDir, CLI_NAME);
  const failed = (reason: string): CliInstallResult => ({ kind: "failed", link, reason });
  try {
    await fs.access(shim);
  } catch {
    // An unpackaged build: its resources are Electron's own.
    return failed(`no shim at ${shim}`);
  }
  const before = await alreadyThere(link, shim);
  if (before !== null) return before;
  try {
    await fs.symlink(shim, link);
    return { kind: "installed", link };
  } catch (e) {
    if (!needsAdministrator(e)) return (await alreadyThere(link, shim)) ?? failed(String(e));
  }
  try {
    if ((await elevate(elevatedLinkScript(shim, targetDir))) === "cancelled") {
      return { kind: "cancelled" };
    }
  } catch (e) {
    return failed(String(e));
  }
  const after = await alreadyThere(link, shim);
  if (after === null) return failed(`no ${link} after linking`);
  return after.kind === "alreadyInstalled" ? { kind: "installed", link } : after;
}

/** `text` as an AppleScript string literal. */
function appleScriptString(text: string): string {
  return `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

/** Node's `execFile`, as far as `osascriptElevate` uses it. */
export type ExecFile = (
  file: string,
  args: string[],
  callback: (error: ExecFileException | null, stdout: string, stderr: string) => void
) => unknown;

/** AppleScript's error number for a prompt the user cancelled. */
const USER_CANCELED = -128;

/** `Elevate` on macOS: `do shell script … with administrator privileges`,
 *  which asks in the system's own prompt. */
export function osascriptElevate(execFile: ExecFile): Elevate {
  return (script) =>
    new Promise((resolve, reject) => {
      execFile(
        "/usr/bin/osascript",
        ["-e", `do shell script ${appleScriptString(script)} with administrator privileges`],
        (error, _stdout, stderr) => {
          if (error === null) resolve("done");
          else if (stderr.includes(`(${USER_CANCELED})`)) resolve("cancelled");
          else reject(new Error(stderr.trim() || error.message));
        }
      );
    });
}

/** What the menu's entry says of `result`, in a message box: `null` for a
 *  prompt the user declined, which needs no answer. */
export function cliInstallMessage(
  result: CliInstallResult,
  l10n: L10n
): { type: "info" | "warning" | "error"; message: string; detail?: string } | null {
  switch (result.kind) {
    case "installed":
    case "alreadyInstalled":
      return { type: "info", message: l10n.t("desktop.cli.installed", result.link) };
    case "occupied":
      return {
        type: "warning",
        message: l10n.t("desktop.cli.occupied", result.link),
        ...(result.pointsTo !== null && {
          detail: l10n.t("desktop.cli.occupiedPointsTo", result.pointsTo)
        })
      };
    case "failed":
      return {
        type: "error",
        message: l10n.t("desktop.cli.failed", result.link),
        detail: result.reason
      };
    case "cancelled":
      return null;
  }
}
