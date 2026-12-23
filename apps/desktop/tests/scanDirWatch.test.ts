import * as fs from "node:fs";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { searchDirectoryForRepos } from "@ging/core/backend/utils/repoSearch";
import { identifyRepository } from "@ging/core/extension/repoWorktrees";
import { createRecentChanges } from "@ging/desktop/recentChanges";
import {
  createScanDirectories,
  isReadableDirectory,
  SCAN_DEPTH,
  searchScanDirectory
} from "@ging/desktop/scanDirectories";
import {
  createScanDirWatch,
  POLL_EVERY_MS,
  RESCAN_AFTER_MS,
  type ScanDirWatchDeps,
  type WatchFolder
} from "@ging/desktop/scanDirWatch";

import { makeRepo, makeTempDir, rmrf, toRepoPath } from "@ging/core/tests/helpers";

// The watch on the scan directories (#766), over real folders: the clock is
// faked, and so is the platform's watch but in the last tests, which hear of
// real folders coming and going.

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});
afterEach(() => void vi.useRealTimers());

/** An empty folder for a scan directory, removed when the test ends. */
function scanDir(): string {
  const dir = toRepoPath(makeTempDir("ging-scan-dir-"));
  onTestFinished(() => rmrf(dir));
  return dir;
}

const mkdir = (...parts: string[]) => {
  const folder = path.posix.join(...parts);
  fs.mkdirSync(folder, { recursive: true });
  return folder;
};

/** A folder the walk takes for a repository. */
const repoIn = (...parts: string[]) => path.posix.dirname(mkdir(...parts, ".git"));

/** A platform's watches, told by hand what they hear. */
function fakeWatches() {
  type Open = { onEntry: (name: string | null) => void; onError: (error: unknown) => void };
  const open = new Map<string, Open>();
  /** Folders no watch opens on, by what it throws. */
  const refused = new Map<string, Error>();
  const watchFolder: WatchFolder = (folder, onEntry, onError) => {
    const error = refused.get(folder);
    if (error !== undefined) throw error;
    const mine = { onEntry, onError };
    open.set(folder, mine);
    return {
      close: () => {
        if (open.get(folder) === mine) open.delete(folder);
      }
    };
  };
  return {
    watchFolder,
    refused,
    watched: () => [...open.keys()].toSorted(),
    heard: (folder: string, name: string | null) => open.get(folder)!.onEntry(name),
    failed: (folder: string, error: unknown) => open.get(folder)!.onError(error)
  };
}

function setUp(more: Partial<ScanDirWatchDeps> = {}) {
  const watches = fakeWatches();
  const log = vi.fn<(message: string) => void>();
  const logError = vi.fn<(message: string) => void>();
  /** What the scans found last, by directory: what the Home page lists. */
  const found = new Map<string, readonly string[]>();
  const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async (dir) => {
    const repos = await searchDirectoryForRepos(dir, 2, "git", []);
    found.set(dir, repos.toSorted());
    return repos;
  });
  const watch = createScanDirWatch({
    depth: 2,
    rescan,
    logger: { log, logError },
    watchFolder: watches.watchFolder,
    ...more
  });
  onTestFinished(() => watch.dispose());
  /** Wait until `times` scans in all have ended. */
  const scanned = async (times: number) => {
    await calledTimes(rescan, times);
    await rescan.mock.results[times - 1].value;
    await settled();
  };
  return { ...watches, watch, rescan, found, log, logError, scanned };
}

/** Real time enough for the looks at the disk under way to end. */
const { setTimeout: realSetTimeout } = globalThis;
const settled = (ms = 50) => new Promise((resolve) => realSetTimeout(resolve, ms));

/** Wait, in real time, until `count` is `wanted`: `vi.waitFor` and
 *  `expect.poll` move the faked clock on as they wait. */
async function reaches(count: () => number, wanted: number): Promise<void> {
  const deadline = Date.now() + 5000;
  const wait = async (): Promise<void> => {
    if (count() === wanted || Date.now() > deadline) return;
    await settled(10);
    await wait();
  };
  await wait();
  expect(count()).toBe(wanted);
}
const calledTimes = (fn: { mock: { calls: unknown[] } }, times: number) =>
  reaches(() => fn.mock.calls.length, times);

const pass = (ms: number) => vi.advanceTimersByTime(ms);

describe("createScanDirWatch", () => {
  it("watches each directory and the folders right below it, no repository", async () => {
    const root = scanDir();
    repoIn(root, "app");
    const group = mkdir(root, "group");
    repoIn(group, "lib");
    mkdir(group, "plain", "deeper");
    fs.writeFileSync(path.join(root, "notes.txt"), "");
    const { watch, watched, scanned } = setUp();

    watch.watch([root]);
    await scanned(1);

    expect(watched()).toEqual([root, group]);
  });

  it("watches nothing in a scan directory that is a repository, or a folder of one", async () => {
    const repo = makeRepo();
    onTestFinished(() => rmrf(repo));
    const inside = mkdir(toRepoPath(repo), "packages");
    mkdir(inside, "core");
    const { watch, watched, scanned } = setUp();

    watch.watch([inside]);
    await scanned(1);

    expect(watched()).toEqual([]);
  });

  it("rescans the directory once for all the folders that came within a minute", async () => {
    const root = scanDir();
    const other = scanDir();
    const { watch, heard, rescan, scanned } = setUp();
    watch.watch([root, other]);
    await scanned(2);

    mkdir(root, "a");
    heard(root, "a");
    await settled();
    pass(30_000);
    mkdir(root, "b");
    heard(root, "b");
    await settled();
    pass(29_999);
    mkdir(root, "c");
    heard(root, "c");
    await settled();
    expect(rescan).toHaveBeenCalledTimes(2);

    pass(1);
    await scanned(3);
    expect(rescan).toHaveBeenLastCalledWith(root);
    pass(RESCAN_AFTER_MS * 10);
    await settled();
    expect(rescan).toHaveBeenCalledTimes(3);
  });

  it("finds a repository cloned while no Home page shows, a minute later", async () => {
    const root = scanDir();
    const { watch, heard, found, scanned } = setUp();
    watch.watch([root]);
    await scanned(1);
    expect(found.get(root)).toEqual([]);

    const clone = toRepoPath(makeRepo());
    fs.renameSync(clone, `${root}/cloned`);
    heard(root, "cloned");
    await settled();
    pass(RESCAN_AFTER_MS);
    await scanned(2);

    expect(found.get(root)).toEqual([`${root}/cloned`]);
  });

  it("has it on the recent changes before a new tab's page asks, as the app wires them", async () => {
    const root = scanDir();
    const watches = fakeWatches();
    const scans = createScanDirectories({
      store: { get: (_key, initial) => initial, update: async () => {} },
      isReadable: isReadableDirectory,
      search: (dir) => searchScanDirectory(dir, "git"),
      onChange: () => changes.findNew()
    });
    const activity = vi.fn<Parameters<typeof createRecentChanges>[0]["activity"]>();
    const changes = createRecentChanges({
      recent: { list: () => [] },
      scanned: scans,
      identify: (folder) => identifyRepository(folder, "git"),
      activity,
      onChange: () => {}
    });
    scans.add([root]);
    const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async (dir) => {
      await scans.rescan(dir);
      return scans.repos(dir);
    });
    const { watch } = setUp({ depth: SCAN_DEPTH, rescan, watchFolder: watches.watchFolder });
    watch.watch(scans.list().map((dir) => dir.path));
    await calledTimes(rescan, 1);
    await settled();

    fs.renameSync(makeRepo(), `${root}/cloned`);
    watches.heard(root, "cloned");
    await settled();
    pass(RESCAN_AFTER_MS);

    await reaches(() => changes.list()?.length ?? 0, 1);
    expect(changes.list()).toEqual([
      expect.objectContaining({ path: `${root}/cloned`, branch: "main", changedAt: null })
    ]);
    expect(activity).not.toHaveBeenCalled();
  });

  it("watches a folder that came, and no longer one that went", async () => {
    const root = scanDir();
    const old = mkdir(root, "old");
    const { watch, heard, watched, scanned } = setUp();
    watch.watch([root]);
    await scanned(1);
    expect(watched()).toEqual([root, old]);

    fs.rmdirSync(old);
    const come = mkdir(root, "come");
    heard(root, "old");
    heard(root, "come");
    await settled();
    pass(RESCAN_AFTER_MS);
    await scanned(2);

    expect(watched()).toEqual([root, come]);
  });

  it("drops a deleted repository, and the watch on the folder it was in", async () => {
    const root = scanDir();
    const group = mkdir(root, "group");
    fs.renameSync(makeRepo(), `${group}/app`);
    const { watch, heard, found, watched, scanned } = setUp();
    watch.watch([root]);
    await scanned(1);
    expect(found.get(root)).toEqual([`${group}/app`]);

    rmrf(group);
    // Its own watch tells of it too, by its own name.
    heard(group, "group");
    await settled();
    expect(watched()).toEqual([root]);
    pass(RESCAN_AFTER_MS);
    await scanned(2);

    expect(found.get(root)).toEqual([]);
    expect(watched()).toEqual([root]);
  });

  it("watches a folder made anew at the same path in place of the one deleted", async () => {
    const root = scanDir();
    const group = mkdir(root, "group");
    const { watch, heard, watched, rescan, scanned } = setUp();
    watch.watch([root]);
    await scanned(1);

    fs.renameSync(group, `${root}/moved`);
    mkdir(root, "group");
    heard(root, "group");
    await settled();
    pass(RESCAN_AFTER_MS);
    await scanned(2);
    expect(watched()).toEqual([root, group, `${root}/moved`]);

    // The watch now open is the new folder's: what it hears counts.
    mkdir(group, "app");
    heard(group, "app");
    await settled();
    pass(RESCAN_AFTER_MS);
    await scanned(3);
    expect(rescan).toHaveBeenCalledTimes(3);
  });

  it("takes no notice of files, nor of a folder that is still the one it was", async () => {
    const root = scanDir();
    repoIn(root, "app");
    const { watch, heard, rescan, scanned } = setUp();
    watch.watch([root]);
    await scanned(1);

    fs.writeFileSync(path.join(root, "notes.txt"), "");
    heard(root, "notes.txt");
    fs.rmSync(path.join(root, "notes.txt"));
    heard(root, "notes.txt");
    mkdir(root, "app", "src");
    heard(root, "app");
    await settled();
    pass(RESCAN_AFTER_MS * 2);
    await settled();

    expect(rescan).toHaveBeenCalledTimes(1);
  });

  it("rescans when the platform does not say what came or went", async () => {
    const root = scanDir();
    const { watch, heard, scanned } = setUp();
    watch.watch([root]);
    await scanned(1);

    heard(root, null);
    await settled();
    pass(RESCAN_AFTER_MS);

    await scanned(2);
  });

  it.each(["a watch that fails", "a watch that cannot be opened"])(
    "says %s in the log, and rescans that directory every five minutes",
    async (what) => {
      const root = scanDir();
      const group = mkdir(root, "group");
      const other = scanDir();
      const { watch, failed, refused, found, log, rescan, watched, scanned } = setUp();
      const error = new Error("ENOSPC: System limit for number of file watchers reached");
      if (what === "a watch that cannot be opened") refused.set(group, error);
      watch.watch([root, other]);
      await scanned(2);
      if (what === "a watch that fails") {
        failed(group, error);
        await settled();
      }

      expect(log).toHaveBeenCalledExactlyOnceWith(
        `scan directories: cannot watch ${root}, rescanning it every 5 minutes instead: ` +
          `${group}: Error: ENOSPC: System limit for number of file watchers reached`
      );
      expect(watched()).toEqual([other]);

      fs.renameSync(makeRepo(), `${group}/app`);
      pass(POLL_EVERY_MS - 1);
      await settled();
      expect(rescan).toHaveBeenCalledTimes(2);
      pass(1);
      await scanned(3);
      expect(rescan).toHaveBeenLastCalledWith(root);
      expect(found.get(root)).toEqual([`${group}/app`]);
      pass(POLL_EVERY_MS);
      await scanned(4);
      expect(log).toHaveBeenCalledTimes(1);
    }
  );

  it("polls a directory that is not there, and finds what it has once it is back", async () => {
    const root = scanDir();
    const disk = `${root}/disk`;
    const { watch, found, log, scanned } = setUp();
    watch.watch([disk]);
    await scanned(1);
    expect(log).toHaveBeenCalledTimes(1);

    mkdir(disk);
    fs.renameSync(makeRepo(), `${disk}/app`);
    pass(POLL_EVERY_MS);
    await scanned(2);

    expect(found.get(disk)).toEqual([`${disk}/app`]);
  });

  it("polls a directory that went away while it was watched", async () => {
    const root = scanDir();
    const disk = mkdir(root, "disk");
    const { watch, heard, log, watched, scanned } = setUp();
    watch.watch([disk]);
    await scanned(1);

    rmrf(disk);
    heard(disk, "disk");
    await settled();

    expect(log).toHaveBeenCalledExactlyOnceWith(
      `scan directories: cannot watch ${disk}, rescanning it every 5 minutes instead: ` +
        "the folder is not there"
    );
    expect(watched()).toEqual([]);
    pass(POLL_EVERY_MS);
    await scanned(2);
  });

  it("goes on after a scan that failed", async () => {
    const root = scanDir();
    const rescan = vi
      .fn<ScanDirWatchDeps["rescan"]>()
      .mockRejectedValueOnce(new Error("no git"))
      .mockResolvedValue([]);
    const { watch, heard, logError } = setUp({ rescan });
    watch.watch([root]);
    await calledTimes(logError, 1);
    expect(logError).toHaveBeenCalledWith(
      `scan directories: rescanning ${root} failed: Error: no git`
    );

    mkdir(root, "a");
    heard(root, "a");
    await settled();
    pass(RESCAN_AFTER_MS);
    await calledTimes(rescan, 2);
  });

  it("scans once more, after the scan under way, when asked meanwhile", async () => {
    const root = scanDir();
    let answer!: (repos: string[]) => void;
    const rescan = vi
      .fn<ScanDirWatchDeps["rescan"]>()
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
      .mockResolvedValue([]);
    const { watch, heard } = setUp({ rescan });
    watch.watch([root]);
    await calledTimes(rescan, 1);
    mkdir(root, "a");
    heard(root, "a");
    await settled();
    pass(RESCAN_AFTER_MS);
    await settled();
    expect(rescan).toHaveBeenCalledTimes(1);

    answer([]);
    await calledTimes(rescan, 2);
  });

  it("goes on after a scan that never answers", async () => {
    const root = scanDir();
    const rescan = vi
      .fn<ScanDirWatchDeps["rescan"]>()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue([]);
    const { watch, heard } = setUp({ rescan });
    watch.watch([root]);
    await calledTimes(rescan, 1);
    pass(2 * 60_000);
    await settled();

    mkdir(root, "a");
    heard(root, "a");
    await settled();
    pass(RESCAN_AFTER_MS);
    await calledTimes(rescan, 2);
  });

  it("polls a directory with a folder that does not answer", async () => {
    const root = scanDir();
    const share = mkdir(root, "share");
    const { stat } = fs.promises;
    const asked = vi
      .spyOn(fs.promises, "stat")
      .mockImplementation(((at: string, options: fs.BigIntOptions) =>
        at === share ? new Promise(() => {}) : stat(at, options)) as typeof stat);
    onTestFinished(() => asked.mockRestore());
    const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async () => []);
    const { watch, log, watched } = setUp({ rescan });
    watch.watch([root]);
    await settled();
    expect(watched()).toEqual([root]);
    pass(15_000);
    await calledTimes(rescan, 1);

    expect(log).toHaveBeenCalledExactlyOnceWith(
      `scan directories: cannot watch ${root}, rescanning it every 5 minutes instead: ` +
        "it did not answer in time"
    );
    expect(watched()).toEqual([]);
    pass(POLL_EVERY_MS);
    await calledTimes(rescan, 2);
  });

  it("leaves no watch and no timer for a directory taken out, nor for any once disposed of", async () => {
    const [watchedDir, waitingDir, polledDir, kept] = [scanDir(), scanDir(), scanDir(), scanDir()];
    // No git asked, whose client leaves timers of its own.
    const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async () => []);
    const { watch, heard, refused, watched } = setUp({ rescan });
    refused.set(polledDir, new Error("EACCES"));
    watch.watch([watchedDir, waitingDir, polledDir, kept]);
    await calledTimes(rescan, 4);
    await settled();
    mkdir(waitingDir, "a");
    heard(waitingDir, "a");
    await settled();
    expect(vi.getTimerCount()).toBe(2);

    watch.watch([kept]);
    expect(watched()).toEqual([kept]);
    expect(vi.getTimerCount()).toBe(0);

    mkdir(kept, "a");
    heard(kept, "a");
    await settled();
    expect(vi.getTimerCount()).toBe(1);
    watch.dispose();
    watch.watch([kept]);
    await settled();
    expect(watched()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(rescan).toHaveBeenCalledTimes(4);
  });

  it("opens no watch for a directory taken out while it was being looked at", async () => {
    const root = scanDir();
    mkdir(root, "a");
    const { watch, watched, rescan } = setUp();
    watch.watch([root]);
    watch.watch([]);
    await settled();

    expect(watched()).toEqual([]);
    expect(rescan).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("hears of real folders in the directory, and of none in a repository", async () => {
    const root = scanDir();
    const app = repoIn(root, "app");
    const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async () => [app]);
    const { watch } = setUp({ rescan, watchFolder: undefined });
    watch.watch([root]);
    await calledTimes(rescan, 1);
    await settled();

    mkdir(app, "src", "deeper");
    await settled(300);
    expect(vi.getTimerCount()).toBe(0);

    repoIn(root, "cloned");
    await reaches(() => vi.getTimerCount(), 1);
    pass(RESCAN_AFTER_MS);
    await calledTimes(rescan, 2);
  });
});
