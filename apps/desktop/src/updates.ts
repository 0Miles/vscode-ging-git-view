/* The desktop app updating itself (#711, ADR-0040): electron-updater reading
 * this repository's GitHub Releases, on Windows (the NSIS install) and Linux
 * (the AppImage) alone. Kept apart from Electron so vitest can drive it with a
 * fake updater and a fake message box (ADR-0032):
 *
 * - Which copies update themselves (`updateKind`). Elsewhere no updater is
 *   made, so nothing goes on the network: macOS (no signed app to update),
 *   the .deb (installing one needs root) and an unpackaged build.
 * - When: a minute after the app starts, then once a day while it runs, one
 *   check at a time. A version found is downloaded in the background.
 * - What the user is asked: once a version is downloaded, Restart Now or
 *   Later in a message box. Later installs it when GING quits.
 * - What is said: a check the user asked for from the menu says what it
 *   found, or why it failed; GING's own checks only write the log. Every
 *   check, what it found, the download and the install are in the main log. */

import path from "node:path";

import type { HostLogger, L10n } from "@ging/core/host/ports";

import type { NativeDialogs } from "./ports/prompts";

/** Where a version is downloaded by hand: the copies that do not update
 *  themselves are told so. */
export const RELEASES_URL = "https://github.com/0Miles/vscode-ging-git-view/releases";

/** How long after the app starts it first looks for a new version: the
 *  window and the Tabs come back first. */
export const FIRST_CHECK_DELAY_MS = 60_000;

/** How often it looks again while it runs. */
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Which of electron-updater's updaters this copy uses. */
export type UpdateKind = "nsis" | "appImage";

/** What decides whether this copy updates itself. */
export type UpdateWhere = {
  platform: NodeJS.Platform;
  /** `app.isPackaged`. */
  packaged: boolean;
  env: Readonly<Record<string, string | undefined>>;
  /** `process.execPath`: the executable this process runs. */
  execPath: string;
};

/** Whether `file` is inside the folder `dir`, as POSIX paths: Linux's. */
function isInside(file: string, dir: string): boolean {
  const relative = path.posix.relative(dir, file);
  return relative !== "" && !relative.startsWith("..") && !path.posix.isAbsolute(relative);
}

/**
 * The updater this copy uses, or `null` for none. Windows' packaged app is
 * the NSIS installer's: no other Windows target is built. On Linux only the
 * AppImage replaces itself; the .deb needs root to install, so it is left to
 * the user.
 *
 * An AppImage's runtime mounts the image, sets APPDIR to the mount and
 * APPIMAGE to the image's file, and runs the executable from the mount. Both
 * variables are inherited by whatever that app starts, so a .deb GING
 * started from a terminal inside another AppImage app has them too, naming
 * that app's image, which electron-updater's AppImageUpdater would delete and
 * replace with GING's (#711 F1). So this copy is an AppImage only when its
 * own executable is inside APPDIR.
 */
export function updateKind({ platform, packaged, env, execPath }: UpdateWhere): UpdateKind | null {
  if (!packaged) return null;
  if (platform === "win32") return "nsis";
  if (platform !== "linux") return null;
  const image = env.APPIMAGE ?? "";
  const mount = env.APPDIR ?? "";
  return image !== "" && mount !== "" && isInside(execPath, mount) ? "appImage" : null;
}

/** electron-updater's logger. */
export type UpdaterLog = {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
};

/** electron-updater's `AppUpdater`, as far as the controller uses it. */
export type Updater = {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  logger: UpdaterLog | null;
  checkForUpdates(): Promise<{
    isUpdateAvailable: boolean;
    updateInfo: { version: string };
    /** Settles once the version found is downloaded (`autoDownload`). */
    downloadPromise?: Promise<unknown> | null;
  } | null>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
};

export type UpdateControllerDeps = {
  kind: UpdateKind | null;
  /** Made at the first check, only for a copy that updates itself. */
  createUpdater(kind: UpdateKind): Promise<Updater>;
  /** `app.getVersion()`. */
  currentVersion: string;
  /** The message box, looked up when it is shown (main.ts): over the window
   *  while it is there. */
  dialogs(): Pick<NativeDialogs, "showMessageBox">;
  l10n: L10n;
  logger: Pick<HostLogger, "log" | "logError">;
};

export type UpdateController = {
  /** Look a minute from now, then once a day. Called once the window is
   *  there. */
  start(): void;
  /** The menu's Check for Updates...: look now, and say what was found. */
  checkNow(): Promise<void>;
  /** The app is quitting: no more checks. */
  dispose(): void;
};

type Outcome =
  | { kind: "upToDate"; latest: string | null }
  | { kind: "downloaded"; version: string }
  | { kind: "failed"; reason: string };

function reasonOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function createUpdateController({
  kind,
  createUpdater,
  currentVersion,
  dialogs,
  l10n,
  logger
}: UpdateControllerDeps): UpdateController {
  let updater: Promise<Updater> | null = null;
  /** The check running, its download included. */
  let running: Promise<Outcome> | null = null;
  /** The version the running check is downloading. */
  let downloading: string | null = null;
  /** The version downloaded, which installs on quit unless installed now. */
  let downloaded: string | null = null;
  let installingNow = false;
  let firstCheck: ReturnType<typeof setTimeout> | null = null;
  let everyDay: ReturnType<typeof setInterval> | null = null;

  const show = (options: Parameters<NativeDialogs["showMessageBox"]>[0]) =>
    dialogs()
      .showMessageBox(options)
      .catch((e: unknown) => {
        logger.logError(`update: the message box failed: ${reasonOf(e)}`);
        return { response: -1 };
      });

  const getUpdater = (made: UpdateKind) => {
    updater ??= createUpdater(made).then((it) => {
      // In the background, and installed when the app quits unless the user
      // restarts for it first.
      it.autoDownload = true;
      it.autoInstallOnAppQuit = true;
      it.logger = {
        info: (message) => logger.log(`updater: ${message}`),
        warn: (message) => logger.log(`updater: ${message}`),
        error: (message) => logger.logError(`updater: ${message}`)
      };
      return it;
    });
    return updater;
  };

  /** Restart Now or Later, for the version downloaded. */
  const offerRestart = async (version: string) => {
    const { response } = await show({
      type: "info",
      message: l10n.t("desktop.update.ready", version),
      detail: l10n.t("desktop.update.readyDetail"),
      buttons: [l10n.t("desktop.update.restartNow"), l10n.t("desktop.update.later")],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    });
    if (response !== 0) {
      logger.log(`update: ${version} installs when GING quits`);
      return;
    }
    logger.log(`update: installing ${version} now, restarting`);
    installingNow = true;
    // Silent: the installer's wizard is not shown again; and GING starts
    // again once it is in.
    (await getUpdater(kind!)).quitAndInstall(true, true);
  };

  const runCheck = async (made: UpdateKind, found?: (version: string) => void) => {
    logger.log(`update: checking for a version newer than ${currentVersion}`);
    try {
      const result = await (await getUpdater(made)).checkForUpdates();
      if (result === null || !result.isUpdateAvailable) {
        const latest = result?.updateInfo.version ?? null;
        logger.log(
          `update: ${currentVersion} is up to date${latest === null ? "" : ` (latest ${latest})`}`
        );
        return { kind: "upToDate", latest } satisfies Outcome;
      }
      const { version } = result.updateInfo;
      if (result.downloadPromise === undefined || result.downloadPromise === null)
        throw new Error(`${version} was not downloaded`);
      downloading = version;
      logger.log(`update: ${version} found, downloading`);
      found?.(version);
      await result.downloadPromise;
      downloaded = version;
      logger.log(`update: ${version} downloaded`);
      return { kind: "downloaded", version } satisfies Outcome;
    } catch (e) {
      const reason = reasonOf(e);
      logger.logError(`update: the check failed: ${reason}`);
      return { kind: "failed", reason } satisfies Outcome;
    } finally {
      downloading = null;
    }
  };

  /** A check, one at a time; what it downloads is offered once, whoever
   *  started it. */
  const startCheck = (made: UpdateKind, found?: (version: string) => void) => {
    const check = runCheck(made, found).then((outcome: Outcome) => {
      running = null;
      if (outcome.kind === "downloaded") void offerRestart(outcome.version);
      return outcome;
    });
    running = check;
    return check;
  };

  const scheduledCheck = (made: UpdateKind) => {
    if (downloaded !== null) {
      logger.log(`update: ${downloaded} is downloaded, not looking again`);
      return;
    }
    if (running !== null) {
      logger.log("update: a check is still running, this one skipped");
      return;
    }
    void startCheck(made);
  };

  return {
    start() {
      if (kind === null) {
        logger.log("update: this copy does not update itself");
        return;
      }
      const made = kind;
      firstCheck = setTimeout(() => {
        firstCheck = null;
        scheduledCheck(made);
        everyDay = setInterval(() => scheduledCheck(made), CHECK_INTERVAL_MS);
      }, FIRST_CHECK_DELAY_MS);
    },

    async checkNow() {
      if (kind === null) {
        logger.log("update: asked to check, but this copy does not update itself");
        await show({
          type: "info",
          message: l10n.t("desktop.update.unavailable"),
          detail: RELEASES_URL
        });
        return;
      }
      if (downloaded !== null) {
        await offerRestart(downloaded);
        return;
      }
      const sayDownloading = (version: string) =>
        void show({ type: "info", message: l10n.t("desktop.update.downloading", version) });
      let outcome: Outcome;
      if (running === null) {
        outcome = await startCheck(kind, sayDownloading);
      } else if (downloading !== null) {
        // Found already: asked about once it is in.
        sayDownloading(downloading);
        return;
      } else {
        outcome = await running;
      }
      if (outcome.kind === "upToDate") {
        await show({ type: "info", message: l10n.t("desktop.update.upToDate", currentVersion) });
      } else if (outcome.kind === "failed") {
        await show({
          type: "error",
          message: l10n.t("desktop.update.failed"),
          detail: outcome.reason
        });
      }
    },

    dispose() {
      if (firstCheck !== null) clearTimeout(firstCheck);
      if (everyDay !== null) clearInterval(everyDay);
      firstCheck = null;
      everyDay = null;
      if (downloaded !== null && !installingNow) {
        logger.log(`update: installing ${downloaded} as GING quits`);
      }
    }
  };
}
