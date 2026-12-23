/* The desktop app updating itself (#711, ADR-0040): electron-updater reading
 * this repository's GitHub Releases, on Windows (the NSIS install) and Linux
 * (the AppImage); on macOS, telling of a new version the user downloads
 * (macRelease.ts). Kept apart from Electron so vitest can drive it with a
 * fake updater, a fake look at the releases and a fake message box
 * (ADR-0032):
 *
 * - Which copies update themselves, and which only tell (`updateKind`).
 *   Elsewhere nothing is made, so nothing goes on the network: the .deb
 *   (installing one needs root) and an unpackaged build. A copy installed
 *   from a clone (ADR-0043) updates from that clone instead, on every
 *   platform (sourceUpdate.ts).
 * - When: a minute after the app starts, then once a day while it runs, one
 *   check at a time. A version found is downloaded in the background; on
 *   macOS, the user is told of it.
 * - What the user is asked: once a version is downloaded, Restart Now or
 *   Later in a message box. Later installs it when GING quits. On macOS:
 *   Download (the DMG, in the browser), Skip This Version (GING's own checks
 *   do not tell of it again) or Later (told again at the next launch).
 * - What is said: a check the user asked for from the menu says what it
 *   found, or why it failed; GING's own checks only write the log. Every
 *   check, what it found, the download and the install are in the main log. */

import path from "node:path";

import type { HostLogger, L10n } from "@ging/core/host/ports";

import { isNewer, type LatestRelease, RELEASES_URL } from "./macRelease";
import type { NativeDialogs } from "./ports/prompts";

/** How long after the app starts it first looks for a new version: the
 *  window and the Tabs come back first. */
export const FIRST_CHECK_DELAY_MS = 60_000;

/** How often it looks again while it runs. */
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Which of electron-updater's updaters this copy uses; or, for the
 *  packaged mac app, `notify`: it tells of a new version, which the user
 *  downloads (it is ad-hoc signed, and Squirrel.Mac replaces only a Developer
 *  ID signed app). */
export type UpdateKind = "nsis" | "appImage" | "notify" | "source";

/** The copies electron-updater updates. */
export type SelfUpdateKind = Exclude<UpdateKind, "notify">;

/** What decides whether this copy updates itself. */
export type UpdateWhere = {
  platform: NodeJS.Platform;
  /** `app.isPackaged`. */
  packaged: boolean;
  env: Readonly<Record<string, string | undefined>>;
  /** `process.execPath`: the executable this process runs. */
  execPath: string;
  /** Whether this copy was installed from a clone (sourceUpdate.ts). */
  fromSource: boolean;
};

/** Whether `file` is inside the folder `dir`, as POSIX paths: Linux's. */
function isInside(file: string, dir: string): boolean {
  const relative = path.posix.relative(dir, file);
  return relative !== "" && !relative.startsWith("..") && !path.posix.isAbsolute(relative);
}

/**
 * The updater this copy uses, or `null` for none. Windows' packaged app is
 * the NSIS installer's: no other Windows target is built. The packaged mac
 * app only tells of a new version (`notify`). On Linux only the AppImage
 * replaces itself; the .deb needs root to install, so it is left to the user.
 *
 * An AppImage's runtime mounts the image, sets APPDIR to the mount and
 * APPIMAGE to the image's file, and runs the executable from the mount. Both
 * variables are inherited by whatever that app starts, so a .deb GING
 * started from a terminal inside another AppImage app has them too, naming
 * that app's image, which electron-updater's AppImageUpdater would delete and
 * replace with GING's (#711 F1). So this copy is an AppImage only when its
 * own executable is inside APPDIR.
 *
 * A copy installed from a clone, on any platform, updates from that clone
 * (`source`, ADR-0043): never from the Releases, whose version would replace
 * it with another kind of copy.
 */
export function updateKind({
  platform,
  packaged,
  env,
  execPath,
  fromSource
}: UpdateWhere): UpdateKind | null {
  if (!packaged) return null;
  if (fromSource) return "source";
  if (platform === "win32") return "nsis";
  if (platform === "darwin") return "notify";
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

/** The version a mac copy was told not to tell of again (Skip This
 *  Version): kept in the global tier of `HostStorage` (main.ts). */
export type SkippedVersion = {
  get(): string | null;
  set(version: string): PromiseLike<void>;
};

export type UpdateControllerDeps = {
  kind: UpdateKind | null;
  /** Made at the first check, only for a copy that updates itself. */
  createUpdater(kind: SelfUpdateKind): Promise<Updater>;
  /** `notify`'s look at the latest release (macRelease.ts). */
  latestRelease?: () => Promise<LatestRelease>;
  /** `notify`'s Download: the DMG's address, opened in the browser. */
  openDownload?: (url: string) => void;
  /** `notify`'s Skip This Version. */
  skipped?: SkippedVersion;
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
  /** `notify`'s: a later version, whose DMG is at `url`. */
  | { kind: "available"; version: string; url: string }
  | { kind: "failed"; reason: string };

function reasonOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function createUpdateController({
  kind,
  createUpdater,
  latestRelease,
  openDownload,
  skipped,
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
  /** `notify`'s: the versions told of in this run, which GING's own checks do
   *  not tell of again before the next launch. */
  const toldOf = new Set<string>();
  /** A menu check is waiting on the running one: what it finds is told of
   *  whatever GING's own checks would. */
  let askedFor = false;
  let firstCheck: ReturnType<typeof setTimeout> | null = null;
  let everyDay: ReturnType<typeof setInterval> | null = null;

  const show = (options: Parameters<NativeDialogs["showMessageBox"]>[0]) =>
    dialogs()
      .showMessageBox(options)
      .catch((e: unknown) => {
        logger.logError(`update: the message box failed: ${reasonOf(e)}`);
        return { response: -1 };
      });

  const getUpdater = (made: SelfUpdateKind) => {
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
    (await getUpdater(kind as SelfUpdateKind)).quitAndInstall(true, true);
  };

  /** `notify`'s Download, Skip This Version or Later, for a later version. */
  const offerDownload = async (version: string, url: string) => {
    toldOf.add(version);
    const { response } = await show({
      type: "info",
      message: l10n.t("desktop.update.available", version),
      detail: l10n.t("desktop.update.availableDetail"),
      buttons: [
        l10n.t("desktop.update.download"),
        l10n.t("desktop.update.skipVersion"),
        l10n.t("desktop.update.later")
      ],
      defaultId: 0,
      cancelId: 2,
      noLink: true
    });
    if (response === 0) {
      logger.log(`update: opening the download of ${version}`);
      openDownload?.(url);
    } else if (response === 1) {
      logger.log(`update: ${version} skipped, not told of again`);
      await skipped?.set(version);
    } else {
      logger.log(`update: ${version} left for later`);
    }
  };

  /** Whether GING's own check tells of `version`: not once it was told of in
   *  this run, nor once the user skipped it. */
  const tellsOf = (version: string) => !toldOf.has(version) && skipped?.get() !== version;

  /** `notify`'s check: the latest release, and whether it has a DMG for this
   *  Mac. */
  const lookAtRelease = async (): Promise<Outcome> => {
    if (latestRelease === undefined) throw new Error("no look at the releases was given");
    const { version, downloadUrl } = await latestRelease();
    if (!isNewer(version, currentVersion)) {
      logger.log(`update: ${currentVersion} is up to date (latest ${version})`);
      return { kind: "upToDate", latest: version };
    }
    if (downloadUrl === null) {
      logger.log(`update: ${version} is out, with no DMG for this Mac yet`);
      return { kind: "upToDate", latest: null };
    }
    logger.log(`update: ${version} found, at ${downloadUrl}`);
    return { kind: "available", version, url: downloadUrl };
  };

  const runCheck = async (made: UpdateKind, found?: (version: string) => void) => {
    logger.log(`update: checking for a version newer than ${currentVersion}`);
    try {
      if (made === "notify") return await lookAtRelease();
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

  /** A check, one at a time; what it downloads, or on macOS finds, is
   *  offered once, whoever started it. GING's own check tells of a version
   *  found only when `tellsOf` it; a menu check, always. */
  const startCheck = (made: UpdateKind, found?: (version: string) => void) => {
    const check = runCheck(made, found).then((outcome: Outcome) => {
      running = null;
      const asking = askedFor;
      askedFor = false;
      if (outcome.kind === "downloaded") void offerRestart(outcome.version);
      if (outcome.kind === "available" && (asking || tellsOf(outcome.version))) {
        void offerDownload(outcome.version, outcome.url);
      }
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
        void show({
          type: "info",
          // From a clone, "downloading" is building it there.
          message: l10n.t(
            kind === "source" ? "desktop.update.building" : "desktop.update.downloading",
            version
          )
        });
      let outcome: Outcome;
      if (running === null) {
        askedFor = true;
        outcome = await startCheck(kind, sayDownloading);
      } else if (downloading !== null) {
        // Found already: asked about once it is in.
        sayDownloading(downloading);
        return;
      } else {
        askedFor = true;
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
