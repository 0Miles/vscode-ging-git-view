import * as fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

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

/** A folder that has a `.git`, which is all a test that says itself what a
 *  scan finds needs of a repository. */
const repoIn = (...parts: string[]) => path.posix.dirname(mkdir(...parts, ".git"));

/** A platform's watches, told by hand what they hear. */
function fakeWatches() {
  type Open = { onEvent: Parameters<WatchFolder>[1]; onError: (error: unknown) => void };
  const open = new Map<string, Open>();
  /** Folders no watch opens on, by what it throws. */
  const refused = new Map<string, Error>();
  const watchFolder: WatchFolder = (folder, onEvent, onError) => {
    const error = refused.get(folder);
    if (error !== undefined) throw error;
    const mine = { onEvent, onError };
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
    heard: (folder: string, name: string | null, changed = false) =>
      open.get(folder)!.onEvent(name, changed),
    failed: (folder: string, error: unknown) => open.get(folder)!.onError(error)
  };
}

function setUp(more: Partial<ScanDirWatchDeps> = {}) {
  const watches = fakeWatches();
  const log = vi.fn<(message: string) => void>();
  /** What the scans found last, by directory: what the Home page lists. */
  const found = new Map<string, readonly string[]>();
  const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async (dir) => {
    const repos = await searchScanDirectory(dir, "git");
    found.set(dir, repos.toSorted());
    return repos;
  });
  const watch = createScanDirWatch({
    depth: SCAN_DEPTH,
    scanned: more.rescan ?? rescan,
    rescan,
    logger: { log },
    watchFolder: watches.watchFolder,
    rootOnly: false,
    ...more
  });
  onTestFinished(() => watch.dispose());
  /** Wait until `times` scans in all have ended. */
  const scanned = async (times: number) => {
    await calledTimes(rescan, times);
    await rescan.mock.results[times - 1].value;
    await settled();
  };
  return { ...watches, watch, rescan, found, log, scanned };
}

/** The looks at `folders`, on a disk that does not answer: how many wait for
 *  it now. `back` has it answer. */
function deadDisk(folders: string[]) {
  let waiting: (() => void)[] = [];
  let dead = true;
  const { stat, opendir } = fs.promises;
  const answered = (at: unknown) =>
    dead && folders.includes(toRepoPath(String(at)))
      ? new Promise<void>((resolve) => waiting.push(resolve))
      : Promise.resolve();
  const spies = [
    vi.spyOn(fs.promises, "stat").mockImplementation((async (...args: Parameters<typeof stat>) => {
      await answered(args[0]);
      return stat(...args);
    }) as typeof stat),
    vi.spyOn(fs.promises, "opendir").mockImplementation(async (...args) => {
      await answered(args[0]);
      return opendir(...args);
    })
  ];
  // For the search, which has them by name.
  syncBuiltinESMExports();
  const back = () => {
    dead = false;
    for (const go of waiting) go();
    waiting = [];
  };
  onTestFinished(() => {
    back();
    for (const spy of spies) spy.mockRestore();
    syncBuiltinESMExports();
  });
  return { held: () => waiting.length, back };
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
    fs.renameSync(makeRepo(), `${root}/app`);
    const group = mkdir(root, "group");
    fs.renameSync(makeRepo(), `${group}/lib`);
    mkdir(group, "plain", "deeper");
    // As the scan, which goes on below what git takes for no repository.
    const none = repoIn(root, "none");
    fs.writeFileSync(path.join(root, "notes.txt"), "");
    const { watch, watched, scanned } = setUp();

    watch.watch([root]);
    await scanned(1);

    expect(watched()).toEqual([root, group, none]);
  });

  it("watches a scan directory that is a folder of a repository as any other", async () => {
    const repo = makeRepo();
    onTestFinished(() => rmrf(repo));
    const inside = mkdir(toRepoPath(repo), "packages");
    const core = mkdir(inside, "core");
    const { watch, watched, scanned } = setUp();

    watch.watch([inside]);
    await scanned(1);

    expect(watched()).toEqual([inside, core]);
  });

  it.each(["the folder", "its .git"])(
    "rescans a scan directory that is a repository, and finds out once %s has gone",
    async (what) => {
      const root = scanDir();
      const repo = mkdir(root, "mono");
      rmrf(repo);
      fs.renameSync(makeRepo(), repo);
      const { watch, watched, found, log, rescan, scanned } = setUp();
      watch.watch([repo]);
      await scanned(1);
      expect(found.get(repo)).toEqual([repo]);
      // Nothing made in it is heard of.
      expect(watched()).toEqual([]);
      mkdir(repo, "packages");
      pass(POLL_EVERY_MS - 1);
      await settled();
      expect(rescan).toHaveBeenCalledTimes(1);

      rmrf(what === "the folder" ? repo : `${repo}/.git`);
      pass(1);
      await scanned(2);
      expect(found.get(repo)).toEqual([]);
      if (what === "the folder") return;

      // A folder of folders from then on, watched as one.
      expect(watched()).toEqual([repo, `${repo}/packages`]);
      expect(vi.getTimerCount()).toBe(0);
      expect(log).not.toHaveBeenCalled();
    }
  );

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
    const { watch } = setUp({ rescan, watchFolder: watches.watchFolder });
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

  it("tells a scan directory made anew at the same path at once from the one it watched", async () => {
    const dir = mkdir(scanDir(), "code");
    const { watch, heard, watched, log, scanned } = setUp();
    watch.watch([dir]);
    await scanned(1);

    fs.renameSync(dir, `${dir}.bak`);
    const come = mkdir(dir, "come");
    // Told by its own name, on macOS as a change when it is seconds old.
    heard(dir, "code", true);
    await settled();
    expect(watched()).toEqual([]);
    pass(RESCAN_AFTER_MS);
    await scanned(2);

    expect(watched()).toEqual([dir, come]);
    expect(log).not.toHaveBeenCalled();
  });

  it("hears of the folders below through the scan directory's watch where only that is open", async () => {
    const root = scanDir();
    const group = mkdir(root, "group");
    repoIn(root, "app");
    const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async () => [`${root}/app`]);
    const { watch, heard, watched } = setUp({ rescan, rootOnly: true });
    watch.watch([root]);
    await calledTimes(rescan, 1);
    await settled();
    expect(watched()).toEqual([root]);

    mkdir(root, "app", "src");
    heard(root, "app", true);
    fs.writeFileSync(`${group}/notes.txt`, "");
    heard(root, "group", true);
    await settled();
    expect(vi.getTimerCount()).toBe(0);

    mkdir(group, "cloned");
    heard(root, "group", true);
    await settled();
    expect(vi.getTimerCount()).toBe(1);
    pass(RESCAN_AFTER_MS);
    await calledTimes(rescan, 2);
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

  it("polls a directory whose scan failed", async () => {
    const root = scanDir();
    const rescan = vi
      .fn<ScanDirWatchDeps["rescan"]>()
      .mockRejectedValueOnce(new Error("no git"))
      .mockResolvedValue([]);
    const { watch, log } = setUp({ rescan });
    watch.watch([root]);
    await calledTimes(log, 1);
    expect(log).toHaveBeenCalledWith(
      `scan directories: cannot watch ${root}, rescanning it every 5 minutes instead: Error: no git`
    );

    pass(POLL_EVERY_MS);
    await calledTimes(rescan, 2);
  });

  it("scans once more, after the scan under way, when asked meanwhile", async () => {
    const root = scanDir();
    let answer!: (repos: string[]) => void;
    const rescan = vi
      .fn<ScanDirWatchDeps["rescan"]>()
      .mockResolvedValueOnce([])
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
      .mockResolvedValue([]);
    const { watch, heard } = setUp({ rescan });
    const comes = async (name: string) => {
      mkdir(root, name);
      heard(root, name);
      await settled();
      pass(RESCAN_AFTER_MS);
      await settled();
    };
    watch.watch([root]);
    await calledTimes(rescan, 1);
    await settled();
    await comes("a");
    expect(rescan).toHaveBeenCalledTimes(2);
    await comes("b");
    expect(rescan).toHaveBeenCalledTimes(2);

    answer([]);
    await calledTimes(rescan, 3);
  });

  it("polls a directory whose scan never answers, and looks at none of its folders", async () => {
    const root = scanDir();
    const rescan = vi
      .fn<ScanDirWatchDeps["rescan"]>()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue([]);
    const { watch, log, watched } = setUp({ rescan });
    watch.watch([root]);
    await calledTimes(rescan, 1);
    pass(2 * 60_000);
    await calledTimes(log, 1);
    expect(log).toHaveBeenCalledWith(
      `scan directories: cannot watch ${root}, rescanning it every 5 minutes instead: ` +
        "it did not answer in time"
    );
    expect(watched()).toEqual([]);

    pass(POLL_EVERY_MS);
    await calledTimes(rescan, 2);
  });

  it("rescans for what came between the scan and the watch", async () => {
    const root = scanDir();
    const group = mkdir(root, "group");
    await settled();
    const rescan = vi
      .fn<ScanDirWatchDeps["rescan"]>()
      .mockImplementationOnce(async () => {
        await settled();
        mkdir(group, "late");
        return [];
      })
      .mockResolvedValue([]);
    const { watch } = setUp({ rescan });
    watch.watch([root]);
    await calledTimes(rescan, 1);
    await settled(150);
    expect(vi.getTimerCount()).toBe(1);
    pass(RESCAN_AFTER_MS);
    await calledTimes(rescan, 2);
    await settled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("polls a directory with a folder that does not answer, and scans it no more until it does", async () => {
    const root = scanDir();
    const share = mkdir(root, "share");
    const { back } = deadDisk([share]);
    const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async () => []);
    const { watch, log, watched } = setUp({ rescan });
    watch.watch([root]);
    await calledTimes(rescan, 1);
    await settled();
    expect(watched()).toEqual([root]);
    pass(15_000);
    await calledTimes(log, 1);
    expect(log).toHaveBeenCalledWith(
      `scan directories: cannot watch ${root}, rescanning it every 5 minutes instead: ` +
        "it did not answer in time"
    );
    expect(watched()).toEqual([]);

    pass(POLL_EVERY_MS);
    await settled();
    expect(rescan).toHaveBeenCalledTimes(1);
    back();
    await settled();
    pass(POLL_EVERY_MS);
    await calledTimes(rescan, 2);
  });

  // Each look at a disk that does not answer holds one of the four threads
  // every read of the disk shares.
  it.each([
    { layout: "two scan directories", dirs: ["d1", "d2"], dead: ["d1", "d2"] },
    { layout: "a folder in each of two subfolders", dirs: ["d"], dead: ["d/g1/m1", "d/g2/m2"] },
    {
      layout: "two folders in each of two subfolders",
      dirs: ["d"],
      dead: ["d/g1/m1", "d/g1/m2", "d/g2/m3", "d/g2/m4"]
    }
  ])("looks at a dead disk no more than its scan does: $layout", async ({ dirs, dead }) => {
    const root = scanDir();
    for (const folder of [...dirs, ...dead]) mkdir(root, folder);
    const { held } = deadDisk(dead.map((folder) => `${root}/${folder}`));
    const scans = createScanDirectories({
      store: { get: (_key, initial) => initial, update: async () => {} },
      isReadable: isReadableDirectory,
      search: (dir) => searchScanDirectory(dir, "git"),
      onChange: () => {}
    });
    scans.add(dirs.map((dir) => `${root}/${dir}`));
    const { watch } = setUp({
      scanned: (dir) => scans.scanOnce(dir).then(() => scans.repos(dir)),
      rescan: (dir) => scans.rescan(dir).then(() => scans.repos(dir))
    });
    watch.watch(scans.list().map((dir) => dir.path));

    await settled();
    pass(15_000);
    await settled();
    expect(held()).toBe(2);
    pass(POLL_EVERY_MS * 3);
    await settled();
    expect(held()).toBe(2);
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
    const { watch, watched } = setUp();
    watch.watch([root]);
    watch.watch([]);
    await settled();

    expect(watched()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  /** On the platform's own watch, opened as the app opens it there. */
  const onDisk = { watchFolder: undefined, rootOnly: undefined };

  it("hears of real folders in the directory and right below it, and of none in a repository", async () => {
    const root = scanDir();
    const app = repoIn(root, "app");
    const group = mkdir(root, "group");
    const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async () => [app]);
    const { watch } = setUp({ rescan, ...onDisk });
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
    await settled();

    repoIn(group, "cloned");
    await reaches(() => vi.getTimerCount(), 1);
    pass(RESCAN_AFTER_MS);
    await calledTimes(rescan, 3);
  });

  it("keeps no one from renaming or deleting a folder it watches, or the directory", async () => {
    const root = scanDir();
    const dir = mkdir(root, "code");
    const group = mkdir(dir, "group");
    mkdir(dir, "other");
    const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async () => []);
    const { watch } = setUp({ rescan, ...onDisk });
    watch.watch([dir]);
    await calledTimes(rescan, 1);
    await settled();

    // Each at the first try.
    fs.renameSync(group, `${dir}/renamed`);
    fs.rmdirSync(`${dir}/renamed`);
    fs.renameSync(dir, `${root}/moved`);
    fs.rmSync(`${root}/moved`, { recursive: true });
    expect(fs.readdirSync(root)).toEqual([]);
  });

  // Why Windows has `rootOnly`.
  it.runIf(process.platform === "win32")(
    "Windows renames no folder with a watch open on one in it",
    () => {
      const root = scanDir();
      const dir = mkdir(root, "code");
      const watcher = fs.watch(mkdir(dir, "group"));
      try {
        expect(() => fs.renameSync(dir, `${root}/moved`)).toThrow(/EPERM|EBUSY|EACCES/);
      } finally {
        watcher.close();
      }
    }
  );
});
