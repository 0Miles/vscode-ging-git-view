import { type ChildProcess, execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { type ElectronApplication, expect, test } from "@playwright/test";

import { type FeedRequest, type FeedServer, startFeedServer } from "./feedServer";
import { isolatedGitEnv } from "./fixtureRepo";
import { APP_DIR, launchApp } from "./launch";
import { answerMessageBoxes } from "./mainProcess";

/** #711's reading of a channel file: smoke/updateFeed.js, plain CommonJS,
 *  which desktop-release.yml checks the release's feed with. */
const { readFeed } = require(path.join(APP_DIR, "smoke", "updateFeed.js")) as {
  readFeed(text: string): { version: string | null; files: { url: string }[] };
};

// The app updating itself, end to end (#712; the updater is #711's): an
// installed GING 0.0.1 on Windows (NSIS) or Linux (AppImage) checks a feed,
// downloads 0.0.2 from it, asks Restart Now or Later — answered Restart Now
// by the message box's stand-in (mainProcess.ts) — and once it has quit,
// 0.0.2 is what is installed. Nobody at the keyboard. Against it, a feed
// whose version is the installed one, and a feed whose checksums do not
// match its installer: neither installs anything.
//
// It runs only in desktop-update-e2e.yml, which builds 0.0.1 and 0.0.2 fed
// from a server on 127.0.0.1 (smoke/localFeedConfig.js), installs 0.0.1 and
// makes the inspectable copy Playwright drives (ADR-0039): on Windows a copy
// of the install folder, the NSIS installer 0.0.1 downloads then updating
// the install it finds in the registry; on Linux a copy of the AppImage's
// contents, started with APPIMAGE naming the installed AppImage and APPDIR
// the copy's folder, as the AppImage runtime would set them for the image
// and its mount: the image is the file the updater replaces. The
// server is this spec's own (feedServer.ts), at the port the builds were
// given:
//
//   GING_E2E_UPDATE_FEED       the feed's URL, http://127.0.0.1:<port>/
//   GING_E2E_UPDATE_OLD        0.0.1's build folder (its own latest*.yml)
//   GING_E2E_UPDATE_NEW        0.0.2's build folder
//   GING_E2E_UPDATE_INSTALLED  the install folder (Windows), or the folder
//                              the AppImage is in (Linux)
//   GING_E2E_APP               the inspectable copy (launch.ts)

const FEED_URL = process.env.GING_E2E_UPDATE_FEED || null;

test.skip(
  FEED_URL === null,
  "the update E2E runs on CI's installed builds only (desktop-update-e2e.yml)"
);

/** A variable desktop-update-e2e.yml sets beside GING_E2E_UPDATE_FEED. */
function wanted(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
}

/** The versions desktop-update-e2e.yml builds. */
const OLD_VERSION = "0.0.1";
const NEW_VERSION = "0.0.2";
/** The channel file electron-updater asks a generic server for. */
const CHANNEL_FILE = process.platform === "win32" ? "latest.yml" : "latest-linux.yml";

/** By when the app has asked the feed: its first check is a while after its
 *  first window (#711, a minute), and a machine on CI is slow to start one. */
const CHECKED_WITHIN_MS = 180_000;
/** By when the installer, a hundred MB or so from 127.0.0.1, is downloaded
 *  and checked: the box, or the error in the log. */
const DOWNLOADED_WITHIN_MS = 120_000;
/** By when the update is installed once 0.0.1 has quit: NSIS runs its
 *  installer then. */
const INSTALLED_WITHIN_MS = 180_000;
/** How long the app is watched doing nothing more once it has done what it
 *  was to do: no installer asked for, no box. */
const QUIET_MS = 15_000;

test.describe.configure({ timeout: 10 * 60_000 });

let scratch: string;
let env: NodeJS.ProcessEnv;
let app: ElectronApplication | null = null;
let feed: FeedServer | null = null;

const userData = () => path.join(scratch, "userData");
const boxesFile = () => path.join(scratch, "boxes.jsonl");

/** The feed at the port the builds were given, serving `dir`. */
function serve(dir: string, wrongSha512 = false): Promise<FeedServer> {
  const port = Number(new URL(FEED_URL!).port);
  return startFeedServer({ dir, port, wrongSha512 });
}

/** The installed 0.0.1, driven through its inspectable copy; every message
 *  box answered with its first button, and kept in `boxesFile`. */
async function launchOld(): Promise<ElectronApplication> {
  app = await launchApp(["--lang=en-US", APP_DIR, `--user-data-dir=${userData()}`], env);
  await answerMessageBoxes(app, [], boxesFile());
  return app;
}

/** The message boxes the app showed, as it put them. */
function boxes(): { buttons?: string[]; message?: string }[] {
  if (!existsSync(boxesFile())) return [];
  return readFileSync(boxesFile(), "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { buttons?: string[]; message?: string });
}

const mainLog = () => {
  const file = path.join(userData(), "logs", "main.log");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
};

/** Until the feed has had a request `matching`. */
async function requested(
  matching: (request: FeedRequest) => boolean,
  what: string,
  timeout: number
): Promise<void> {
  await expect
    .poll(() => feed!.requests.some(matching), { message: `a request for ${what}`, timeout })
    .toBe(true);
}

/** Until the app's process has exited, by itself. The process rather than the
 *  ElectronApplication: Playwright drops what is behind that once the app is
 *  gone, and its `process()` throws from then on. */
async function exitOf(child: ChildProcess, timeout: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`the app is still running after ${timeout} ms`)),
      timeout
    );
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `1.2.3.0`, as Windows gives a file's version, as `1.2.3`. */
const threePart = (version: string) => version.replace(/^(\d+\.\d+\.\d+)\.0$/, "$1");

/**
 * The installed app's version, as the system has it. On Windows the
 * uninstall entry of the install in GING_E2E_UPDATE_INSTALLED (its
 * DisplayVersion), with the installed GING.exe's own version beside it when
 * the two differ; on Linux the version inside the one AppImage there.
 */
function installedVersion(): string {
  return process.platform === "win32" ? windowsInstalledVersion() : appImageVersion();
}

function windowsInstalledVersion(): string {
  const dir = wanted("GING_E2E_UPDATE_INSTALLED").replaceAll("'", "''");
  const script = [
    `$dir = '${dir}'.TrimEnd('\\')`,
    "$entry = Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' |",
    "  ForEach-Object { Get-ItemProperty $_.PSPath } |",
    "  Where-Object { $_.UninstallString -and $_.UninstallString.ToLower().Contains($dir.ToLower()) } |",
    "  Select-Object -First 1",
    "$exe = Join-Path $dir 'GING.exe'",
    "$file = if (Test-Path $exe) { (Get-Item $exe).VersionInfo.ProductVersion } else { $null }",
    "@{ entry = $entry.DisplayVersion; file = $file } | ConvertTo-Json -Compress"
  ].join("\n");
  const read = JSON.parse(
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8"
    })
  ) as { entry: string | null; file: string | null };
  const entry = read.entry ?? "no uninstall entry";
  const file = read.file === null ? "no GING.exe" : threePart(read.file);
  return entry === file ? entry : `${entry} (GING.exe ${file})`;
}

/** The AppImages in the folder 0.0.1's was put in. */
const appImages = () => {
  const dir = wanted("GING_E2E_UPDATE_INSTALLED");
  return readdirSync(dir)
    .filter((name) => name.endsWith(".AppImage"))
    .map((name) => path.join(dir, name));
};

/** The version inside the folder's one AppImage, out of its package.json:
 *  extracted by the AppImage's own runtime, which needs no FUSE for it. */
function appImageVersion(): string {
  const found = appImages();
  if (found.length !== 1) return `${found.length} AppImages: ${found.join(", ")}`;
  const into = mkdtempSync(path.join(os.tmpdir(), "ging-appimage-"));
  try {
    execFileSync(found[0]!, ["--appimage-extract", "resources/app/package.json"], {
      cwd: into,
      stdio: "ignore"
    });
    const manifest = path.join(into, "squashfs-root", "resources", "app", "package.json");
    return (JSON.parse(readFileSync(manifest, "utf8")) as { version: string }).version;
  } finally {
    rmSync(into, { recursive: true, force: true });
  }
}

/** Whatever the update started — 0.0.2, run once installed — gone. */
function stopInstalledApps(): void {
  const dir = process.env.GING_E2E_UPDATE_INSTALLED;
  if (!dir) return;
  if (process.platform === "win32") {
    const script = [
      `$dir = '${dir.replaceAll("'", "''")}'.TrimEnd('\\') + '\\'`,
      "Get-Process -ErrorAction SilentlyContinue |",
      "  Where-Object { $_.Path -and $_.Path.StartsWith($dir, 'OrdinalIgnoreCase') } |",
      "  Stop-Process -Force -ErrorAction SilentlyContinue"
    ].join("\n");
    spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      stdio: "ignore"
    });
  } else {
    // The AppImage's runtime, by its path; what it runs, from where it was
    // extracted to (APPIMAGE_EXTRACT_AND_RUN).
    spawnSync("pkill", ["-f", dir], { stdio: "ignore" });
    spawnSync("pkill", ["-f", "appimage_extracted_"], { stdio: "ignore" });
  }
}

/** What the feed was asked for, and the app's own account of its update, in
 *  the run's output: CI's, where a failure is read. */
function report(): void {
  const lines = mainLog()
    .split("\n")
    .filter((line) => /updat/i.test(line));
  // eslint-disable-next-line no-console -- the run's output is where CI keeps it
  console.log(
    [
      `feed requests: ${JSON.stringify(feed?.requests ?? [])}`,
      `message boxes: ${JSON.stringify(boxes())}`,
      "main log, about updates:",
      ...lines
    ].join("\n")
  );
}

test.beforeEach(() => {
  scratch = mkdtempSync(path.join(os.tmpdir(), "ging-e2e-update-"));
  env = isolatedGitEnv(path.join(scratch, "home"));
  if (process.platform === "linux") {
    // As the AppImage runtime sets them for the app it runs: APPIMAGE the
    // image the updater replaces, APPDIR the folder the executable runs
    // from — the mount, here the copy's folder. The app updates itself only
    // when its executable is inside APPDIR (#711's updateKind), compared as
    // written: the folder spelled as the executable's real path, which is
    // what Electron's process.execPath is on Linux (/proc/self/exe). And
    // the update, once in place, is started without FUSE, as the runner has
    // none.
    const [image] = appImages();
    env.APPIMAGE = image;
    env.APPDIR = path.dirname(realpathSync(wanted("GING_E2E_APP")));
    env.APPIMAGE_EXTRACT_AND_RUN = "1";
  }
  expect(installedVersion(), "the version installed before the test").toBe(OLD_VERSION);
});

test.afterEach(async () => {
  report();
  await app?.close().catch(() => {});
  app = null;
  await feed?.close();
  feed = null;
  stopInstalledApps();
  rmSync(scratch, { recursive: true, force: true });
});

/** The installer files 0.0.2's channel file points at. */
const newInstallers = () =>
  readFeed(readFileSync(path.join(wanted("GING_E2E_UPDATE_NEW"), CHANNEL_FILE), "utf8")).files.map(
    ({ url }) => url
  );

/** Whether the feed was asked for the channel file first, and for one of
 *  `installers` after it. */
function askedInOrder(installers: string[]): { first: string; installerAfter: boolean } {
  const files = feed!.requests.map(({ file }) => file);
  const first = files[0] ?? "nothing";
  return {
    first,
    installerAfter: files.slice(1).some((file) => installers.includes(file))
  };
}

test("a feed whose version is the one installed: the channel file is all the app asks for", async () => {
  const oldBuild = wanted("GING_E2E_UPDATE_OLD");
  expect(readFileSync(path.join(oldBuild, CHANNEL_FILE), "utf8")).toMatch(
    new RegExp(`^version: ${OLD_VERSION.replaceAll(".", "\\.")}$`, "m")
  );
  feed = await serve(oldBuild);
  const running = await launchOld();

  await requested(({ file }) => file === CHANNEL_FILE, CHANNEL_FILE, CHECKED_WITHIN_MS);
  await pause(QUIET_MS);

  expect(new Set(feed.requests.map(({ file }) => file))).toEqual(new Set([CHANNEL_FILE]));
  expect(boxes()).toEqual([]);
  expect(running.process().exitCode, "the app, still running").toBeNull();
  expect(installedVersion()).toBe(OLD_VERSION);
});

test("an installer that does not match the channel file's sha512 is not installed", async () => {
  const installers = newInstallers();
  feed = await serve(wanted("GING_E2E_UPDATE_NEW"), true);
  const running = await launchOld();

  await requested(({ file }) => installers.includes(file), "the installer", CHECKED_WITHIN_MS);
  await expect
    .poll(mainLog, { message: "the mismatch in the main log", timeout: DOWNLOADED_WITHIN_MS })
    .toMatch(/sha512 checksum mismatch/);
  await pause(QUIET_MS);

  expect(askedInOrder(installers)).toEqual({ first: CHANNEL_FILE, installerAfter: true });
  expect(boxes()).toEqual([]);
  expect(running.process().exitCode, "the app, still running").toBeNull();
  expect(installedVersion()).toBe(OLD_VERSION);
  // Nor once it has quit: nothing was downloaded to install then.
  await running.close();
  app = null;
  await pause(QUIET_MS);
  expect(installedVersion()).toBe(OLD_VERSION);
});

test("0.0.1 downloads 0.0.2, is answered Restart Now, and 0.0.2 is what is installed", async () => {
  const installers = newInstallers();
  feed = await serve(wanted("GING_E2E_UPDATE_NEW"));
  // Taken now: the app quits as soon as its box is answered, which may be
  // before the test sees the box.
  const child = (await launchOld()).process();

  await expect
    .poll(() => boxes().length, {
      message: "the box offering to restart",
      timeout: CHECKED_WITHIN_MS + DOWNLOADED_WITHIN_MS
    })
    .toBeGreaterThan(0);
  // The stand-in answered the first button: Restart Now, #711's first.
  expect(boxes()[0]?.buttons?.[0]).toBe("Restart Now");
  await exitOf(child, 60_000);
  app = null;

  await expect
    .poll(installedVersion, {
      message: "the version installed",
      timeout: INSTALLED_WITHIN_MS,
      intervals: [2_000]
    })
    .toBe(NEW_VERSION);
  expect(askedInOrder(installers)).toEqual({ first: CHANNEL_FILE, installerAfter: true });
  expect(boxes()).toHaveLength(1);
});
