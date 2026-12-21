import type { MessageBoxOptions } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LatestRelease } from "@ging/desktop/macRelease";
import {
  CHECK_INTERVAL_MS,
  createUpdateController,
  FIRST_CHECK_DELAY_MS,
  type Updater,
  type UpdateKind,
  updateKind
} from "@ging/desktop/updates";

// The auto-update controller (#711, ADR-0040) around electron-updater, with a
// fake updater and a fake message box: which copies of GING update
// themselves, when they look, what the user is asked once a version is in,
// and what is said when a check fails.

const l10n = {
  t: (key: string, ...args: (string | number | boolean)[]) =>
    args.length === 0 ? `<${key}>` : `<${key}:${args.join(",")}>`
};

const DAY_MS = 24 * 60 * 60 * 1000;

type CheckResult = Awaited<ReturnType<Updater["checkForUpdates"]>>;

/** A promise settled from outside. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** electron-updater's updater as far as the controller uses it: each check
 *  answers with the next of `answers`, or the last one again. */
function fakeUpdater(...answers: (() => Promise<CheckResult>)[]) {
  const updater = {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    logger: null as Updater["logger"],
    checkForUpdates: vi.fn(() => (answers.length > 1 ? answers.shift()! : answers[0]!)()),
    quitAndInstall: vi.fn()
  };
  return updater;
}

const upToDate = (): Promise<CheckResult> =>
  Promise.resolve({ isUpdateAvailable: false, updateInfo: { version: "1.2.0" } });

const available =
  (download: Promise<unknown> = Promise.resolve([])) =>
  (): Promise<CheckResult> =>
    Promise.resolve({
      isUpdateAvailable: true,
      updateInfo: { version: "1.3.0" },
      downloadPromise: download as Promise<string[]>
    });

/** The mac app's look at the latest release: one with no DMG for this Mac
 *  yet, and one that fails. */
const noDmg = (): Promise<LatestRelease> =>
  Promise.resolve({ version: "1.3.0", downloadUrl: null });
const failing = () => Promise.reject(new Error("net::ERR_NAME_NOT_RESOLVED"));

/** A controller over `updater` for `kind`, with its message box answering
 *  `response` and a log kept line by line. */
function controller(
  updater: ReturnType<typeof fakeUpdater>,
  { kind = "nsis" as UpdateKind | null, response = 1 } = {}
) {
  const boxes: MessageBoxOptions[] = [];
  const logged: string[] = [];
  const errors: string[] = [];
  const createUpdater = vi.fn(async (_kind: UpdateKind) => updater as Updater);
  const updates = createUpdateController({
    kind,
    createUpdater,
    currentVersion: "1.2.0",
    dialogs: () => ({
      showMessageBox: async (options: MessageBoxOptions) => {
        boxes.push(options);
        return { response };
      }
    }),
    l10n,
    logger: {
      log: (line: string) => logged.push(line),
      logError: (line: string) => errors.push(line)
    }
  });
  return { updates, boxes, logged, errors, createUpdater };
}

/** Lets every settled promise's callbacks run. */
async function settle() {
  // One after another: each turn lets the next callback in the chain run.
  // eslint-disable-next-line no-await-in-loop
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("which copies of GING update themselves", () => {
  // Where each copy's executable is: the AppImage runtime mounts the image at
  // APPDIR and runs the executable from there; the .deb's is in /opt/GING.
  const OWN_MOUNT = { APPIMAGE: "/home/a/GING.AppImage", APPDIR: "/tmp/.mount_GINGab12" };
  const IN_OWN_MOUNT = "/tmp/.mount_GINGab12/ging";
  const DEB = "/opt/GING/ging";
  it.each([
    // The NSIS installer is the only Windows target built.
    ["win32", true, {}, "C:\\Users\\a\\AppData\\Local\\Programs\\GING\\GING.exe", "nsis"],
    // An AppImage's runtime sets APPIMAGE to the image's path and APPDIR to
    // where it mounted it, which the executable runs from.
    ["linux", true, OWN_MOUNT, IN_OWN_MOUNT, "appImage"],
    // The .deb: no APPIMAGE.
    ["linux", true, {}, DEB, null],
    // The .deb started from a shell inside another AppImage app (`ging` keeps
    // the terminal's environment, cliShim.ts): that app's APPIMAGE and APPDIR
    // are inherited. Updating would replace the other app's image (#711 F1).
    [
      "linux",
      true,
      { APPIMAGE: "/home/u/Cursor-1.7.52.AppImage", APPDIR: "/tmp/.mount_Cursor" },
      DEB,
      null
    ],
    // An APPIMAGE with no APPDIR to say the executable is the image's.
    ["linux", true, { APPIMAGE: "/home/a/GING.AppImage" }, IN_OWN_MOUNT, null],
    // APPDIR naming a folder whose name only begins like the executable's.
    [
      "linux",
      true,
      { APPIMAGE: "/home/u/Other.AppImage", APPDIR: "/tmp/.mount_GING" },
      IN_OWN_MOUNT,
      null
    ],
    // Ad-hoc signed, so it cannot replace itself: it tells of a new version.
    ["darwin", true, {}, "/Applications/GING.app/Contents/MacOS/GING", "notify"],
    ["win32", false, {}, "C:\\dev\\electron.exe", null],
    ["linux", false, OWN_MOUNT, IN_OWN_MOUNT, null],
    ["darwin", false, {}, "/dev/Electron", null]
  ] as const)(
    "%s, packaged %s, env %j, executable %s: %s",
    (platform, packaged, env, execPath, kind) => {
      expect(updateKind({ platform, packaged, env, execPath, fromSource: false })).toBe(kind);
    }
  );

  // Installed from a clone (ADR-0043): it updates from the clone on every
  // platform, never from the Releases; unpackaged, it is a dev run.
  it.each([
    ["darwin", true, {}, "/Applications/GING.app/Contents/MacOS/GING", "source"],
    ["win32", true, {}, "C:\\Users\\a\\AppData\\Local\\Programs\\GING-source\\GING.exe", "source"],
    ["linux", true, {}, "/home/a/.local/share/ging-source/ging", "source"],
    ["linux", true, OWN_MOUNT, IN_OWN_MOUNT, "source"],
    ["darwin", false, {}, "/dev/Electron", null]
  ] as const)(
    "from a clone: %s, packaged %s, env %j, executable %s: %s",
    (platform, packaged, env, execPath, kind) => {
      expect(updateKind({ platform, packaged, env, execPath, fromSource: true })).toBe(kind);
    }
  );

  it("makes no updater and so goes on no network where it does not, whatever the time", async () => {
    const updater = fakeUpdater(upToDate);
    const { updates, createUpdater } = controller(updater, { kind: null });
    updates.start();
    await vi.advanceTimersByTimeAsync(3 * DAY_MS);
    expect(createUpdater).not.toHaveBeenCalled();
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it("says where to get a new version when asked from the menu there, still with no updater", async () => {
    const { updates, boxes, createUpdater } = controller(fakeUpdater(upToDate), { kind: null });
    await updates.checkNow();
    expect(createUpdater).not.toHaveBeenCalled();
    expect(boxes).toEqual([
      {
        type: "info",
        message: "<desktop.update.unavailable>",
        detail: "https://github.com/0Miles/vscode-ging-git-view/releases"
      }
    ]);
  });

  it.each(["nsis", "appImage"] as const)(
    "makes its %s updater once, downloading in the background and installing on quit",
    async (kind) => {
      const updater = fakeUpdater(upToDate);
      const { updates, createUpdater } = controller(updater, { kind });
      updates.start();
      await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS + 2 * DAY_MS);
      expect(createUpdater).toHaveBeenCalledTimes(1);
      expect(createUpdater).toHaveBeenCalledWith(kind);
      expect(updater.autoDownload).toBe(true);
      expect(updater.autoInstallOnAppQuit).toBe(true);
      // electron-updater's own lines go to the main log too.
      expect(updater.logger).not.toBeNull();
    }
  );
});

describe("when GING looks for a new version", () => {
  it("looks a minute after it starts, then once a day", async () => {
    expect(FIRST_CHECK_DELAY_MS).toBe(60_000);
    expect(CHECK_INTERVAL_MS).toBe(DAY_MS);
    const updater = fakeUpdater(upToDate);
    const { updates } = controller(updater);
    updates.start();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(DAY_MS - 1);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(DAY_MS);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(3);
  });

  it("starts no check while one is still running, the menu's included", async () => {
    const pending = deferred<CheckResult>();
    const updater = fakeUpdater(() => pending.promise, upToDate);
    const { updates, logged, boxes } = controller(updater);
    updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS + DAY_MS);
    const asked = updates.checkNow();
    await settle();
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(logged).toContain("update: a check is still running, this one skipped");

    pending.resolve({ isUpdateAvailable: false, updateInfo: { version: "1.2.0" } });
    await asked;
    // The menu's waited for the running check and says what it found.
    expect(boxes).toEqual([{ type: "info", message: "<desktop.update.upToDate:1.2.0>" }]);
    await vi.advanceTimersByTimeAsync(DAY_MS);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it("stops looking once a version is downloaded: it installs on quit", async () => {
    const updater = fakeUpdater(available());
    const { updates, logged } = controller(updater);
    updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS + 3 * DAY_MS);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(logged).toContain("update: 1.3.0 is downloaded, not looking again");
  });

  it("stops looking once disposed", async () => {
    const updater = fakeUpdater(upToDate);
    const { updates } = controller(updater);
    updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    updates.dispose();
    await vi.advanceTimersByTimeAsync(3 * DAY_MS);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
  });
});

describe("a downloaded version", () => {
  const restartQuestion = {
    type: "info",
    message: "<desktop.update.ready:1.3.0>",
    detail: "<desktop.update.readyDetail>",
    buttons: ["<desktop.update.restartNow>", "<desktop.update.later>"],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  };

  it("Restart Now installs it at once and starts the new version", async () => {
    const updater = fakeUpdater(available());
    const { updates, boxes, logged } = controller(updater, { response: 0 });
    updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    expect(boxes).toEqual([restartQuestion]);
    // Silent: no installer wizard; run after: GING comes back.
    expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);
    expect(logged).toContain("update: installing 1.3.0 now, restarting");
    updates.dispose();
    expect(logged).not.toContain("update: installing 1.3.0 as GING quits");
  });

  it("Later leaves it to install when GING quits", async () => {
    const updater = fakeUpdater(available());
    const { updates, boxes, logged } = controller(updater, { response: 1 });
    updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    expect(boxes).toEqual([restartQuestion]);
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(updater.autoInstallOnAppQuit).toBe(true);
    expect(logged).toContain("update: 1.3.0 installs when GING quits");
    updates.dispose();
    expect(logged).toContain("update: installing 1.3.0 as GING quits");
  });

  it("is asked about again from the menu, with no new check", async () => {
    const updater = fakeUpdater(available());
    const { updates, boxes } = controller(updater, { response: 1 });
    updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    await updates.checkNow();
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(boxes).toEqual([restartQuestion, restartQuestion]);
  });

  it("from a clone, is said from the menu as it starts building there", async () => {
    const download = deferred<unknown>();
    const { updates, boxes, createUpdater } = controller(fakeUpdater(available(download.promise)), {
      kind: "source"
    });
    const asked = updates.checkNow();
    await settle();
    expect(createUpdater).toHaveBeenCalledWith("source");
    expect(boxes).toEqual([{ type: "info", message: "<desktop.update.building:1.3.0>" }]);
    download.resolve([]);
    await asked;
  });

  it("is said from the menu as it starts downloading, and asked about once it is in", async () => {
    const download = deferred<unknown>();
    const updater = fakeUpdater(available(download.promise));
    const { updates, boxes } = controller(updater);
    const asked = updates.checkNow();
    await settle();
    expect(boxes).toEqual([{ type: "info", message: "<desktop.update.downloading:1.3.0>" }]);
    download.resolve([]);
    await asked;
    await settle();
    expect(boxes).toEqual([
      { type: "info", message: "<desktop.update.downloading:1.3.0>" },
      restartQuestion
    ]);
  });
});

describe("a check that fails", () => {
  it("is only logged when it was GING's own", async () => {
    const updater = fakeUpdater(() => Promise.reject(new Error("net::ERR_INTERNET_DISCONNECTED")));
    const { updates, boxes, errors } = controller(updater);
    updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    expect(boxes).toEqual([]);
    expect(errors).toEqual(["update: the check failed: net::ERR_INTERNET_DISCONNECTED"]);
  });

  it("is said in a box when the menu asked", async () => {
    const updater = fakeUpdater(() => Promise.reject(new Error("HttpError: 404")));
    const { updates, boxes, errors } = controller(updater);
    await updates.checkNow();
    expect(boxes).toEqual([
      { type: "error", message: "<desktop.update.failed>", detail: "HttpError: 404" }
    ]);
    expect(errors).toEqual(["update: the check failed: HttpError: 404"]);
  });

  it("a download that fails is a failed check: logged, and said when the menu asked", async () => {
    const download = deferred<unknown>();
    const updater = fakeUpdater(available(download.promise));
    const { updates, boxes, errors } = controller(updater);
    const asked = updates.checkNow();
    await settle();
    download.reject(new Error("sha512 checksum mismatch"));
    await asked;
    expect(errors).toEqual(["update: the check failed: sha512 checksum mismatch"]);
    expect(boxes).toEqual([
      { type: "info", message: "<desktop.update.downloading:1.3.0>" },
      { type: "error", message: "<desktop.update.failed>", detail: "sha512 checksum mismatch" }
    ]);
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it("says GING is up to date when the menu asked and there is nothing newer", async () => {
    const { updates, boxes } = controller(fakeUpdater(upToDate));
    await updates.checkNow();
    expect(boxes).toEqual([{ type: "info", message: "<desktop.update.upToDate:1.2.0>" }]);
  });
});

describe("the main log", () => {
  it("records each check, what it found, the download and the install", async () => {
    const updater = fakeUpdater(upToDate, available());
    const { updates, logged } = controller(updater, { response: 0 });
    updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS + DAY_MS);
    expect(logged.filter((line) => line.startsWith("update: "))).toEqual([
      "update: checking for a version newer than 1.2.0",
      "update: 1.2.0 is up to date (latest 1.2.0)",
      "update: checking for a version newer than 1.2.0",
      "update: 1.3.0 found, downloading",
      "update: 1.3.0 downloaded",
      "update: installing 1.3.0 now, restarting"
    ]);
  });

  it("takes electron-updater's own lines, marked as its", async () => {
    const updater = fakeUpdater(upToDate);
    const { updates, logged, errors } = controller(updater);
    await updates.checkNow();
    updater.logger?.info("Checking for update");
    updater.logger?.warn("slow");
    updater.logger?.error("Error: boom");
    expect(logged).toContain("updater: Checking for update");
    expect(logged).toContain("updater: slow");
    expect(errors).toContain("updater: Error: boom");
  });

  it("says once that a copy does not update itself", () => {
    const { updates, logged } = controller(fakeUpdater(upToDate), { kind: null });
    updates.start();
    expect(logged).toEqual(["update: this copy does not update itself"]);
  });
});

describe("the mac app, which tells of a new version", () => {
  const RELEASE = "https://github.com/0Miles/vscode-ging-git-view/releases";
  const DMG = `${RELEASE}/download/v1.3.0/GING-1.3.0-arm64.dmg`;
  const newer = (): Promise<LatestRelease> =>
    Promise.resolve({ version: "1.3.0", downloadUrl: DMG });
  const same = (): Promise<LatestRelease> =>
    Promise.resolve({ version: "1.2.0", downloadUrl: `${RELEASE}/download/v1.2.0/x.dmg` });
  const offer = {
    type: "info",
    message: "<desktop.update.available:1.3.0>",
    detail: "<desktop.update.availableDetail>",
    buttons: [
      "<desktop.update.download>",
      "<desktop.update.skipVersion>",
      "<desktop.update.later>"
    ],
    defaultId: 0,
    cancelId: 2,
    noLink: true
  };

  /** A `notify` controller whose looks at the latest release answer with the
   *  next of `answers`, or the last one again; its message box answers
   *  `response`, and what was skipped is kept as `skippedVersion` starts. */
  function notifier(
    answers: (() => Promise<LatestRelease>)[],
    { response = 2, skippedVersion = null as string | null } = {}
  ) {
    const boxes: MessageBoxOptions[] = [];
    const logged: string[] = [];
    const errors: string[] = [];
    const kept = { version: skippedVersion };
    const latestRelease = vi.fn(() => (answers.length > 1 ? answers.shift()! : answers[0]!)());
    const openDownload = vi.fn();
    const createUpdater = vi.fn(async () => fakeUpdater(upToDate) as Updater);
    const updates = createUpdateController({
      kind: "notify",
      createUpdater,
      latestRelease,
      openDownload,
      skipped: {
        get: () => kept.version,
        set: async (version) => {
          kept.version = version;
        }
      },
      currentVersion: "1.2.0",
      dialogs: () => ({
        showMessageBox: async (options: MessageBoxOptions) => {
          boxes.push(options);
          return { response };
        }
      }),
      l10n,
      logger: {
        log: (line: string) => logged.push(line),
        logError: (line: string) => errors.push(line)
      }
    });
    return { updates, boxes, logged, errors, kept, latestRelease, openDownload, createUpdater };
  }

  it("looks a minute after it starts, then once a day, and never makes an updater", async () => {
    const { updates, latestRelease, createUpdater, boxes } = notifier([same]);
    updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS - 1);
    expect(latestRelease).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(latestRelease).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2 * DAY_MS);
    expect(latestRelease).toHaveBeenCalledTimes(3);
    expect(createUpdater).not.toHaveBeenCalled();
    expect(boxes).toEqual([]);
  });

  it("Download opens the DMG for this Mac in the browser", async () => {
    const { updates, boxes, logged, openDownload } = notifier([newer], { response: 0 });
    updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    expect(boxes).toEqual([offer]);
    expect(openDownload).toHaveBeenCalledWith(DMG);
    expect(logged.filter((line) => line.startsWith("update: "))).toEqual([
      "update: checking for a version newer than 1.2.0",
      `update: 1.3.0 found, at ${DMG}`,
      "update: opening the download of 1.3.0"
    ]);
  });

  it("Later is told of again at the next launch, not again in this one", async () => {
    const first = notifier([newer]);
    first.updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS + 2 * DAY_MS);
    expect(first.latestRelease).toHaveBeenCalledTimes(3);
    expect(first.boxes).toEqual([offer]);
    expect(first.openDownload).not.toHaveBeenCalled();
    expect(first.kept.version).toBeNull();
    expect(first.logged).toContain("update: 1.3.0 left for later");
    first.updates.dispose();

    const next = notifier([newer]);
    next.updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    expect(next.boxes).toEqual([offer]);
  });

  it("Skip This Version is kept: GING's own checks do not tell of it again, the menu's does", async () => {
    const first = notifier([newer], { response: 1 });
    first.updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    expect(first.kept.version).toBe("1.3.0");
    expect(first.logged).toContain("update: 1.3.0 skipped, not told of again");

    const next = notifier([newer], { skippedVersion: "1.3.0" });
    next.updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS + DAY_MS);
    expect(next.boxes).toEqual([]);
    await next.updates.checkNow();
    expect(next.boxes).toEqual([offer]);
  });

  it("tells of a version later than the one skipped", async () => {
    const later = (): Promise<LatestRelease> =>
      Promise.resolve({ version: "1.4.0", downloadUrl: `${RELEASE}/download/v1.4.0/x.dmg` });
    const { updates, boxes } = notifier([later], { skippedVersion: "1.3.0" });
    updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    expect(boxes.map((box) => box.message)).toEqual(["<desktop.update.available:1.4.0>"]);
  });

  it("does not tell of a release with no DMG for this Mac yet", async () => {
    const { updates, boxes, logged } = notifier([noDmg]);
    updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    expect(boxes).toEqual([]);
    expect(logged).toContain("update: 1.3.0 is out, with no DMG for this Mac yet");
    await updates.checkNow();
    expect(boxes).toEqual([{ type: "info", message: "<desktop.update.upToDate:1.2.0>" }]);
  });

  it("says from the menu that it is up to date", async () => {
    const { updates, boxes, logged } = notifier([same]);
    await updates.checkNow();
    expect(boxes).toEqual([{ type: "info", message: "<desktop.update.upToDate:1.2.0>" }]);
    expect(logged).toContain("update: 1.2.0 is up to date (latest 1.2.0)");
  });

  it("tells once when the menu asks while GING's own check is running", async () => {
    const pending = deferred<LatestRelease>();
    const { updates, boxes, latestRelease } = notifier([() => pending.promise, newer]);
    updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    const asked = updates.checkNow();
    await settle();
    expect(latestRelease).toHaveBeenCalledTimes(1);
    pending.resolve({ version: "1.3.0", downloadUrl: DMG });
    await asked;
    await settle();
    expect(boxes).toEqual([offer]);
  });

  it("a menu check joining GING's own tells of a version skipped", async () => {
    const pending = deferred<LatestRelease>();
    const { updates, boxes } = notifier([() => pending.promise], { skippedVersion: "1.3.0" });
    updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    const asked = updates.checkNow();
    await settle();
    pending.resolve({ version: "1.3.0", downloadUrl: DMG });
    await asked;
    await settle();
    expect(boxes).toEqual([offer]);
  });

  it("a look that fails is logged, and said in a box when the menu asked", async () => {
    const { updates, boxes, errors } = notifier([failing]);
    updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    expect(boxes).toEqual([]);
    await updates.checkNow();
    expect(boxes).toEqual([
      { type: "error", message: "<desktop.update.failed>", detail: "net::ERR_NAME_NOT_RESOLVED" }
    ]);
    expect(errors).toEqual([
      "update: the check failed: net::ERR_NAME_NOT_RESOLVED",
      "update: the check failed: net::ERR_NAME_NOT_RESOLVED"
    ]);
  });
});
