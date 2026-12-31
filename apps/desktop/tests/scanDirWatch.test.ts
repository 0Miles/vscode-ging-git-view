import * as fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { identifyRepository } from "@ging/core/extension/repoWorktrees";
import { createRecentChanges } from "@ging/desktop/recentChanges";
import {
  createScanDirectories,
  type FolderRead,
  isReadableDirectory,
  type ScanDirectories,
  searchScanDirectory
} from "@ging/desktop/scanDirectories";
import {
  createScanDirWatch,
  LOOK_EVERY_MS,
  POLL_EVERY_MS,
  RESCAN_AFTER_MS,
  type Scan,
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

/** What a scan of `dir` finds and reads where the repositories are `repos`,
 *  without asking git, whose client leaves timers of its own. */
function scanOf(dir: string, repos: string[] = []): Scan {
  const read = new Map<string, FolderRead>();
  const identity = (folder: string) => {
    const stat = fs.statSync(folder, { bigint: true });
    return stat.isDirectory() ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : null;
  };
  const walk = (folder: string, levels: number) => {
    if (levels === 0 || repos.includes(folder)) return;
    const inside = new Map<string, string>();
    for (const name of fs.readdirSync(folder)) {
      const one = identity(`${folder}/${name}`);
      if (one !== null) inside.set(name, one);
    }
    read.set(folder, { was: identity(folder)!, inside });
    for (const name of inside.keys()) if (name !== ".git") walk(`${folder}/${name}`, levels - 1);
  };
  walk(dir, 2);
  return { repos, read };
}

/** What the scan of `dir` the app does finds and reads. */
async function realScan(dir: string): Promise<Scan> {
  const read = new Map<string, FolderRead>();
  const repos = await searchScanDirectory(dir, "git", (folder, one) => read.set(folder, one));
  return { repos, read };
}

/** What `scans` last found and read in `dir`, as the app hands it over. */
const lastScan = (scans: ScanDirectories, dir: string): Scan => ({
  repos: scans.repos(dir),
  read: scans.foldersRead(dir)
});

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
    const scan = await realScan(dir);
    found.set(dir, scan.repos.toSorted());
    return scan;
  });
  const watch = createScanDirWatch({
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
    // Git is asked in one, which `settled` does not know of.
    await Promise.all(rescan.mock.results.map(({ value }) => value));
    await settled();
  };
  return { ...watches, watch, rescan, found, log, scanned };
}

/** The reads of the disk under way, by the app's code: those a test holds
 *  (`deadDisk`) are not among them till they are let go. */
let reading = 0;
const counted = <T>(read: Promise<T>): Promise<T> => {
  reading++;
  return read.finally(() => reading--);
};
{
  const { stat, readdir, opendir } = fs.promises;
  Object.assign(fs.promises, {
    stat: (...args: Parameters<typeof stat>) => counted(stat(...args)),
    readdir: (...args: Parameters<typeof readdir>) => counted(readdir(...args)),
    opendir: async (...args: Parameters<typeof opendir>) => {
      const dir = await counted(opendir(...args));
      const close = dir.close.bind(dir);
      return Object.assign(dir, { close: () => counted(close()) });
    }
  });
  // For the search, which has them by name.
  syncBuiltinESMExports();
}

/** Wait until the reads of the disk under way have ended, and those that
 *  follow from them, however long they take: till there have been none for a
 *  few turns of the event loop. One that follows begins in the turn the one
 *  before it ends in. */
const settled = () =>
  new Promise<void>((resolve) => {
    const turn = (quiet: number) => {
      if (quiet === 3) resolve();
      else setImmediate(() => turn(reading === 0 ? quiet + 1 : 0));
    };
    turn(0);
  });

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

/** Have what is under `share`, a network share as Windows spells one, be what
 *  is under `folder`. No other spelling of it is there. */
function mount(share: string, folder: string): void {
  const { stat, readdir } = fs.promises;
  const at = (asked: unknown) => {
    const spelled = String(asked);
    return spelled.startsWith(`${share}/`) ? folder + spelled.slice(share.length) : spelled;
  };
  const spies = [
    vi
      .spyOn(fs.promises, "stat")
      .mockImplementation(((asked: unknown, ...rest: [never]) =>
        stat(at(asked), ...rest)) as typeof stat),
    vi
      .spyOn(fs.promises, "readdir")
      .mockImplementation(((asked: unknown, ...rest: [never]) =>
        readdir(at(asked), ...rest)) as typeof readdir)
  ];
  // For the search, which has them by name.
  syncBuiltinESMExports();
  onTestFinished(() => {
    for (const spy of spies) spy.mockRestore();
    syncBuiltinESMExports();
  });
}

/** Real time, whatever the faked clock says: for what nothing tells the end
 *  of. The reads of the disk are not that (`settled`). */
const { setTimeout: realSetTimeout } = globalThis;
const realTime = (ms: number) => new Promise((resolve) => realSetTimeout(resolve, ms));

/** Real time for the platform's own watches (`onDisk`) to tell of what came or
 *  went, or to show that they do not, and then for the looks at it to end. */
async function platformTells(ms = 300): Promise<void> {
  await realTime(ms);
  await settled();
}

/** Wait, in real time, until `count` is `wanted`: `vi.waitFor` and
 *  `expect.poll` move the faked clock on as they wait. */
async function reaches(count: () => number, wanted: number): Promise<void> {
  const deadline = Date.now() + 5000;
  const wait = async (): Promise<void> => {
    if (count() === wanted || Date.now() > deadline) return;
    // Between two looks at the count.
    await realTime(10);
    await wait();
  };
  await wait();
  expect(count()).toBe(wanted);
}
const calledTimes = (fn: { mock: { calls: unknown[] } }, times: number) =>
  reaches(() => fn.mock.calls.length, times);

const pass = (ms: number) => vi.advanceTimersByTime(ms);

/** `pass`, waiting every few seconds until the looks at the disk begun by then
 *  have `ended`: one that has not in 15 seconds is given up on. */
async function passLooking(ms: number, until = () => false, ended = settled): Promise<void> {
  const step = Math.min(ms, 4000);
  if (step <= 0 || until()) return;
  pass(step);
  await ended();
  await passLooking(ms - step, until, ended);
}

/** `passLooking`, with real time at each step for what the platform's own
 *  watches (`onDisk`) are late to tell. */
const passHearing = (ms: number, until?: () => boolean) =>
  passLooking(ms, until, () => platformTells(100));

/** What a disk makes of a name: the same of one in another case or with its
 *  accents composed another way; each its own; or a short one of Windows'. */
const alike = (name: string) => name.normalize("NFC").toLowerCase();
const exact = (name: string) => name;
const short = (name: string) => (name === "PROGRA~1" ? "Program Files" : name);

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
      search: (dir, onRead) => searchScanDirectory(dir, "git", onRead),
      onChange: () => changes.findNew(),
      onScanned: () => {}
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
      return lastScan(scans, dir);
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

  describe("where a watch is open on the scan directory alone", () => {
    const setUpRoot = (repos: string[] = []) => {
      const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async (dir) => scanOf(dir, repos));
      return { ...setUp({ rescan, rootOnly: true }), rescan };
    };

    it("looks for what came to the folders in it, and rescans once for all within a minute", async () => {
      const root = scanDir();
      const group = mkdir(root, "group");
      const other = mkdir(root, "other");
      const { watch, watched, rescan, log } = setUpRoot();
      watch.watch([root]);
      await calledTimes(rescan, 1);
      await settled();
      expect(watched()).toEqual([root]);

      // Nothing is heard of either.
      mkdir(group, "a");
      pass(LOOK_EVERY_MS);
      await settled();
      mkdir(other, "b");
      pass(RESCAN_AFTER_MS - 1);
      await settled();
      expect(rescan).toHaveBeenCalledTimes(1);
      pass(1);
      await calledTimes(rescan, 2);
      await settled();

      await passLooking(LOOK_EVERY_MS + RESCAN_AFTER_MS);
      expect(rescan).toHaveBeenCalledTimes(2);
      expect(log).not.toHaveBeenCalled();
    });

    it.each([
      { what: "went", change: (group: string) => fs.rmdirSync(`${group}/a`) },
      { what: "is a repository now", change: (group: string) => mkdir(group, ".git") },
      {
        what: "came just after the scan",
        change: () => {},
        late: (group: string) => mkdir(group, "late")
      }
    ])("finds out what $what there", async ({ change, late }) => {
      const root = scanDir();
      const group = mkdir(root, "group");
      mkdir(group, "a");
      const { watch, rescan } = setUpRoot();
      if (late !== undefined) {
        rescan.mockImplementationOnce(async (dir) => {
          const scan = scanOf(dir);
          late(group);
          return scan;
        });
      }
      watch.watch([root]);
      await calledTimes(rescan, 1);
      await settled();

      change(group);
      pass(LOOK_EVERY_MS);
      await settled();
      pass(RESCAN_AFTER_MS);
      await calledTimes(rescan, 2);
    });

    it.each([
      { what: "a folder", name: "app", before: ["app"], make: ["app", ".git"] },
      { what: "the .git of one", name: ".git", before: [".git"], make: [".git", "refs"] }
    ])(
      "finds out that $what there gave way to another of its name between two looks",
      async ({ name, before, make }) => {
        const root = scanDir();
        const group = mkdir(root, "group");
        const was = mkdir(group, ...before);
        const { watch, rescan } = setUpRoot();
        watch.watch([root]);
        await calledTimes(rescan, 1);
        await settled();
        await passLooking(LOOK_EVERY_MS * 2);

        // Moved away, not deleted: a file system may give a new folder the
        // number of one just deleted.
        fs.renameSync(was, `${scanDir()}/${name}`);
        mkdir(group, ...make);
        pass(LOOK_EVERY_MS);
        await settled();
        pass(RESCAN_AFTER_MS);
        await calledTimes(rescan, 2);
        await settled();
        // Once: that one is known from then on.
        await passLooking(LOOK_EVERY_MS + RESCAN_AFTER_MS);
        expect(rescan).toHaveBeenCalledTimes(2);
      }
    );

    it("rescans for no file there, nor for anything in a repository", async () => {
      const root = scanDir();
      const group = mkdir(root, "group");
      const app = repoIn(root, "app");
      const lib = repoIn(group, "lib");
      const { watch, rescan, log } = setUpRoot([app, lib]);
      watch.watch([root]);
      await calledTimes(rescan, 1);
      await settled();

      fs.writeFileSync(`${group}/notes.txt`, "");
      mkdir(app, "src");
      mkdir(lib, "src");
      await passLooking(LOOK_EVERY_MS + RESCAN_AFTER_MS);
      expect(rescan).toHaveBeenCalledTimes(1);
      expect(log).not.toHaveBeenCalled();
    });

    it("looks no more once no directory is watched", async () => {
      const [root, plain] = [scanDir(), scanDir()];
      mkdir(root, "group");
      const { watch, failed, rescan } = setUpRoot();
      watch.watch([root]);
      await calledTimes(rescan, 1);
      await settled();
      expect(vi.getTimerCount()).toBe(1);

      // One with no folder in it has none to look at.
      watch.watch([plain]);
      await calledTimes(rescan, 2);
      await settled();
      expect(vi.getTimerCount()).toBe(0);

      // Polled: that alone, not looked at beside it.
      watch.watch([root]);
      await calledTimes(rescan, 3);
      await settled();
      failed(root, new Error("EIO"));
      await settled();
      expect(vi.getTimerCount()).toBe(1);
      await passLooking(LOOK_EVERY_MS + RESCAN_AFTER_MS);
      expect(rescan).toHaveBeenCalledTimes(3);

      watch.dispose();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("looks no more when it is disposed of during a look", async () => {
      const root = scanDir();
      mkdir(root, "group");
      const { watch, rescan } = setUpRoot();
      watch.watch([root]);
      await calledTimes(rescan, 1);
      await settled();
      pass(LOOK_EVERY_MS);
      watch.dispose();
      await settled();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("holds one look at a dead disk in all, though every directory is on it", async () => {
      const root = scanDir();
      const dirs = ["d1", "d2", "d3"].map((name) => mkdir(root, name));
      for (const dir of dirs) mkdir(dir, "group", "a");
      const { watch, log, rescan } = setUpRoot();
      watch.watch(dirs);
      await calledTimes(rescan, 3);
      await settled();

      const { held, back } = deadDisk(dirs.map((dir) => `${dir}/group/a`));
      pass(LOOK_EVERY_MS);
      await settled();
      pass(LOOK_EVERY_MS * 3);
      await settled();
      expect(held()).toBe(1);
      expect(log).toHaveBeenCalledExactlyOnceWith(
        `scan directories: cannot watch ${dirs[0]}, rescanning it every 5 minutes instead: ` +
          "it did not answer in time"
      );

      // The others are looked at again once it answers.
      back();
      await settled();
      mkdir(dirs[1], "group", "b");
      pass(LOOK_EVERY_MS);
      await settled();
      pass(RESCAN_AFTER_MS);
      await calledTimes(rescan, 4);
      expect(rescan).toHaveBeenLastCalledWith(dirs[1]);
    });
  });

  it("stays polled while a look does not end, for no other is begun beside it, and is watched again after", async () => {
    const root = scanDir();
    mkdir(root, "group", "a");
    const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async (dir) => scanOf(dir));
    const { watch, watched, log } = setUp({ rescan, rootOnly: true });
    watch.watch([root]);
    await calledTimes(rescan, 1);
    await settled();
    const { back } = deadDisk([`${root}/group/a`]);
    pass(LOOK_EVERY_MS);
    await settled();
    pass(15_000);
    await calledTimes(log, 1);

    // The scan's own look at it was answered.
    watch.saw(root, scanOf(root));
    await settled();
    expect(watched()).toEqual([]);
    pass(POLL_EVERY_MS);
    await calledTimes(rescan, 2);
    await settled();
    expect(watched()).toEqual([]);

    back();
    await settled();
    pass(POLL_EVERY_MS);
    await calledTimes(rescan, 3);
    await settled();
    expect(watched()).toEqual([root]);
    expect(log).toHaveBeenLastCalledWith(`scan directories: watching ${root} again`);
    expect(log).toHaveBeenCalledTimes(2);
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

  it("polls a directory whose watch fails while the folder is being looked at", async () => {
    const root = scanDir();
    const { watch, heard, failed, log, scanned } = setUp();
    watch.watch([root]);
    await scanned(1);

    const { back } = deadDisk([root]);
    heard(root, path.posix.basename(root));
    await settled();
    failed(root, new Error("EIO"));
    back();
    await settled();
    expect(log).toHaveBeenCalledExactlyOnceWith(
      `scan directories: cannot watch ${root}, rescanning it every 5 minutes instead: ` +
        `${root}: Error: EIO`
    );
  });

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
      .mockResolvedValue(scanOf(root));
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
    let answer!: (scan: Scan) => void;
    const rescan = vi
      .fn<ScanDirWatchDeps["rescan"]>()
      .mockImplementationOnce(async (dir) => scanOf(dir))
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
      .mockImplementation(async (dir) => scanOf(dir));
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

    answer(scanOf(root));
    await calledTimes(rescan, 3);
  });

  it("polls a directory whose scan never answers, and looks at none of its folders", async () => {
    const root = scanDir();
    const rescan = vi
      .fn<ScanDirWatchDeps["rescan"]>()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockImplementation(async (dir) => scanOf(dir));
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

  it.each([
    { what: "came to", change: (group: string) => mkdir(group, "late") },
    { what: "went from", change: (group: string) => fs.rmdirSync(`${group}/old`) },
    { what: "made a repository of", change: (group: string) => mkdir(group, ".git") },
    {
      what: "took another's place in",
      change: (group: string) => {
        fs.renameSync(`${group}/old`, `${scanDir()}/old`);
        mkdir(group, "old");
      }
    }
  ])("rescans for what $what a folder between the scan and the watch", async ({ change }) => {
    const root = scanDir();
    const group = mkdir(root, "group");
    mkdir(group, "old");
    const rescan = vi
      .fn<ScanDirWatchDeps["rescan"]>()
      .mockImplementationOnce(async (dir) => {
        const scan = scanOf(dir);
        change(group);
        return scan;
      })
      .mockImplementation(async (dir) => scanOf(dir));
    const { watch } = setUp({ rescan });
    watch.watch([root]);
    await calledTimes(rescan, 1);
    // Past the time limit on opening the watches, a timer too.
    await settled();
    expect(vi.getTimerCount()).toBe(1);
    pass(RESCAN_AFTER_MS);
    await calledTimes(rescan, 2);
    await settled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rescans for what came after a rescan had read the folder, though its event comes once it is over", async () => {
    const root = scanDir();
    const group = mkdir(root, "group");
    const rescan = vi
      .fn<ScanDirWatchDeps["rescan"]>()
      .mockImplementationOnce(async (dir) => scanOf(dir))
      .mockImplementationOnce(async (dir) => {
        const scan = scanOf(dir);
        mkdir(root, "late");
        mkdir(group, "late");
        return scan;
      })
      .mockImplementation(async (dir) => scanOf(dir));
    const { watch, heard, watched } = setUp({ rescan });
    watch.watch([root]);
    await calledTimes(rescan, 1);
    await settled();
    heard(root, null);
    pass(RESCAN_AFTER_MS);
    await calledTimes(rescan, 2);
    await settled();

    heard(group, "late");
    await settled();
    expect(vi.getTimerCount()).toBe(1);
    heard(root, "late");
    await settled();
    pass(RESCAN_AFTER_MS);
    await calledTimes(rescan, 3);
    await settled();
    expect(watched()).toEqual([root, group, `${root}/late`]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("goes by no file's time: a disk's clock may be ahead of the app's", async () => {
    const root = scanDir();
    const group = mkdir(root, "group");
    const ahead = new Date(Date.now() + 3_600_000);
    for (const folder of [group, root]) fs.utimesSync(folder, ahead, ahead);
    const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async (dir) => scanOf(dir));
    const { watch, watched } = setUp({ rescan });
    watch.watch([root]);
    await calledTimes(rescan, 1);
    await settled();

    expect(watched()).toEqual([root, group]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("watches no repository right in a drive, whose path ends in a slash", async () => {
    // As `D:/` and `/` do: a scan finds `D://app` there.
    const drive = `${scanDir()}/`;
    fs.renameSync(makeRepo(), `${drive}app`);
    mkdir(drive, "group");
    const { watch, watched, heard, found, rescan, scanned } = setUp();
    watch.watch([drive]);
    await scanned(1);
    expect(found.get(drive)).toHaveLength(1);
    expect(watched().map((folder) => path.posix.normalize(folder))).toEqual([
      drive,
      `${drive}group`
    ]);

    mkdir(drive, "app", "src");
    heard(drive, "app");
    await settled();
    pass(RESCAN_AFTER_MS);
    await settled();
    expect(rescan).toHaveBeenCalledTimes(1);
  });

  // As a network share is spelled on Windows, where `/srv/share` is another
  // place.
  it.each([
    { how: "with every folder watched", rootOnly: false },
    { how: "with one watch open", rootOnly: true }
  ])(
    "rescans a directory on a network share only once a folder came, $how",
    async ({ rootOnly }) => {
      const disk = scanDir();
      mount("//srv/share", disk);
      mkdir(disk, "code", "group", "a");
      const root = "//srv/share/code";
      const { watch, heard, watched, rescan, scanned } = setUp({ rootOnly });
      watch.watch([root]);
      await scanned(1);
      expect(watched()).toEqual(rootOnly ? [root] : [root, `${root}/group`]);
      await passLooking(LOOK_EVERY_MS + RESCAN_AFTER_MS);
      expect(rescan).toHaveBeenCalledTimes(1);

      mkdir(disk, "code", "came");
      heard(root, "came");
      await settled();
      pass(RESCAN_AFTER_MS);
      await scanned(2);
    }
  );

  it("polls a directory with a folder that does not answer, and scans it no more until it does", async () => {
    const root = scanDir();
    const share = mkdir(root, "share");
    const { back } = deadDisk([share]);
    const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async (dir) => scanOf(dir));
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
      search: (dir, onRead) => searchScanDirectory(dir, "git", onRead),
      onChange: () => {},
      onScanned: (dir) => watch.saw(dir, lastScan(scans, dir))
    });
    scans.add(dirs.map((dir) => `${root}/${dir}`));
    const { watch } = setUp({
      scanned: (dir) => scans.scanOnce(dir).then(() => lastScan(scans, dir)),
      rescan: (dir) => scans.rescan(dir).then(() => lastScan(scans, dir))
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

  it("leaves a thread free when a disk goes while folders on it are looked at, and a page has it scanned", async () => {
    const root = scanDir();
    const dirs = ["d1", "d2"].map((name) => mkdir(root, name));
    for (const dir of dirs) mkdir(dir, "group", "a");
    const scans = createScanDirectories({
      store: { get: (_key, initial) => initial, update: async () => {} },
      isReadable: isReadableDirectory,
      search: (dir, onRead) => searchScanDirectory(dir, "git", onRead),
      onChange: () => {},
      onScanned: (dir) => watch.saw(dir, lastScan(scans, dir))
    });
    scans.add(dirs);
    const { watch } = setUp({
      scanned: (dir) => scans.scanOnce(dir).then(() => lastScan(scans, dir)),
      rescan: (dir) => scans.rescan(dir).then(() => lastScan(scans, dir)),
      rootOnly: true
    });
    watch.watch(dirs);
    await Promise.all(dirs.map((dir) => scans.scanOnce(dir)));
    await settled();

    const { held } = deadDisk([...dirs, ...dirs.map((dir) => `${dir}/group/a`)]);
    pass(LOOK_EVERY_MS);
    await settled();
    expect(held()).toBe(1);
    void scans.rescan();
    pass(POLL_EVERY_MS * 3);
    await settled();
    expect(held()).toBe(3);
  });

  /** The scans of `root` and the watch on it, wired as the app has them; a
   *  folder with a `.git` is a repository. Its watches are the fake ones, each
   *  open on a folder rather than a path, unless `more` has others.
   *  `background` scans are those the watch asked for. */
  const asWired = async (root: string, more: Partial<ScanDirWatchDeps> = {}) => {
    /** Folders that cannot be read; and what a scan waits for, once it looks
     *  whether `root` is there or in it, or has read it all. */
    const disk = {
      unreadable: new Set<string>(),
      silent: { root: Promise.resolve(), inside: Promise.resolve() },
      read: Promise.resolve()
    };
    const scans = createScanDirectories({
      store: { get: (_key, initial) => initial, update: async () => {} },
      isReadable: async (dir) => {
        await disk.silent.root;
        return !disk.unreadable.has(dir) && isReadableDirectory(dir);
      },
      search: async (dir, onRead) => {
        await disk.silent.inside;
        const isRepo = (folder: string) => fs.existsSync(`${folder}/.git`);
        const within = (folder: string) =>
          disk.unreadable.has(folder)
            ? []
            : fs.readdirSync(folder).map((one) => `${folder}/${one}`);
        const repos = isRepo(dir)
          ? [dir]
          : within(dir).flatMap((one) => (isRepo(one) ? one : within(one).filter(isRepo)));
        for (const [folder, read] of scanOf(dir, repos).read) {
          if (!disk.unreadable.has(folder)) onRead(folder, read);
        }
        await disk.read;
        return repos;
      },
      onChange: () => {},
      onScanned: (dir) => set.watch.saw(dir, lastScan(scans, dir))
    });
    onTestFinished(() => scans.dispose());
    const background = vi.fn<ScanDirWatchDeps["rescan"]>((dir) =>
      scans.rescan(dir).then(() => lastScan(scans, dir))
    );
    /** The folder each watch is open on, whatever is at its path now. */
    const on = new Map<string, bigint>();
    const inode = (folder: string) => fs.statSync(folder, { bigint: true }).ino;
    const fake = fakeWatches();
    const watchFolder = vi.fn<WatchFolder>((folder, ...told) => {
      on.set(folder, inode(folder));
      return fake.watchFolder(folder, ...told);
    });
    const set = setUp({
      scanned: (dir) => scans.scanOnce(dir).then(() => lastScan(scans, dir)),
      rescan: background,
      watchFolder,
      ...more
    });
    scans.add([root]);
    set.watch.watch([root]);
    await settled();
    /** A Home page has it scanned. */
    const page = async () => {
      await scans.rescan();
      await settled();
    };
    /** A repository comes to `folder`, which its watch tells, if one is open
     *  on what is there now. */
    const comes = async (folder: string, name: string) => {
      const repo = repoIn(folder, name);
      if (fake.watched().includes(folder) && on.get(folder) === inode(folder)) {
        fake.heard(folder, name);
      }
      await settled();
      return repo;
    };
    const { heard, failed, watched } = fake;
    return { ...set, scans, background, page, comes, disk, watchFolder, heard, failed, watched };
  };

  // Whatever was watched before, what is watched after a scan is what it read.
  describe("after a scan that answered", () => {
    type Wired = Awaited<ReturnType<typeof asWired>>;
    type Where = { at: string; aside: string; scan: () => Promise<void>; disk: Wired["disk"] };
    const goes = ({ at, aside }: Where) => fs.renameSync(at, aside);
    const isBack = ({ at, aside }: Where) => fs.renameSync(aside, at);

    /** What becomes of the scan directory, or of `group` in it, that no watch
     *  is told of, before the last scan. */
    const changes: Record<string, (where: Where) => void | Promise<void>> = {
      "as it was": () => {},
      "another folder": (where) => {
        goes(where);
        mkdir(where.at);
      },
      gone: goes,
      "back as the same folder": async (where) => {
        goes(where);
        await where.scan();
        isBack(where);
      },
      "back as another folder": async (where) => {
        goes(where);
        await where.scan();
        mkdir(where.at);
      },
      "readable again": async ({ at, disk, scan }) => {
        disk.unreadable.add(at);
        await scan();
        disk.unreadable.clear();
      },
      "a repository no more": async ({ at, scan }) => {
        mkdir(at, ".git");
        await scan();
        fs.rmdirSync(`${at}/.git`);
      }
    };
    /** What is watched then, below the scan directory: null when that is
     *  polled. The other folder in it stays as it is. */
    const inPlace = { root: ["", "/group", "/other"], group: ["", "/group", "/other"] };
    const watchedThen: Record<string, { root: string[] | null; group: string[] }> = {
      "as it was": inPlace,
      "another folder": { root: [""], group: ["", "/group", "/other"] },
      gone: { root: null, group: ["", "/other"] },
      "back as the same folder": inPlace,
      "back as another folder": { root: [""], group: ["", "/group", "/other"] },
      "readable again": inPlace,
      "a repository no more": inPlace
    };
    const rows = Object.keys(changes).flatMap((what) =>
      (["root", "group"] as const).flatMap((place) =>
        [
          { by: "a page's scan", own: false, rootOnly: false },
          { by: "a page's scan, one watch open", own: false, rootOnly: true },
          { by: "its own", own: true, rootOnly: false },
          { by: "its own, one watch open", own: true, rootOnly: true }
        ].map((how) => Object.assign(how, { what, place }))
      )
    );

    /** A clone in `folder` is found by the one rescan a minute later, or,
     *  where that is only looked at, once it was. */
    const finds = async ({ comes, background, scans }: Wired, folder: string, looked: boolean) => {
      const asked = background.mock.calls.length;
      const clone = await comes(folder, "clone");
      if (looked) {
        pass(LOOK_EVERY_MS);
        await settled();
      }
      pass(RESCAN_AFTER_MS - 1);
      await settled();
      expect(background).toHaveBeenCalledTimes(asked);
      pass(1);
      await calledTimes(background, asked + 1);
      await settled();
      expect(scans.repos()).toContain(clone);
    };

    const setUpRow = async (rootOnly: boolean) => {
      const base = scanDir();
      const root = mkdir(base, "code");
      const group = mkdir(root, "group");
      mkdir(root, "other");
      const wired = await asWired(root, { rootOnly });
      /** The watch has it scanned, whatever it was that told it to. */
      const own = async () => {
        const asked = wired.background.mock.calls.length;
        if (wired.watched().includes(root)) {
          wired.heard(root, null);
          pass(RESCAN_AFTER_MS);
        } else pass(POLL_EVERY_MS);
        await calledTimes(wired.background, asked + 1);
        await settled();
      };
      return { wired, base, root, group, own };
    };

    it.each(rows)("$place $what, by $by", async ({ what, place, own: byOwn, rootOnly }) => {
      const { wired, base, root, group, own } = await setUpRow(rootOnly);
      const { page, disk, watched, watchFolder, background } = wired;
      const at = place === "root" ? root : group;
      const scan = byOwn ? own : page;
      const opened = watchFolder.mock.calls.length;
      await changes[what]({ at, aside: `${base}/aside`, scan, disk });
      await scan();

      const then = watchedThen[what][place];
      const folders = (then ?? []).map((folder) => root + folder);
      expect(watched()).toEqual(rootOnly ? folders.slice(0, 1) : folders);
      if (what === "as it was") expect(watchFolder).toHaveBeenCalledTimes(opened);
      // No rescan armed: only the poll, or the look at the folders below.
      const looked = rootOnly && folders.length > 1;
      expect(vi.getTimerCount()).toBe(then === null || looked ? 1 : 0);

      if (then === null) {
        // Nothing to clone into, till it is there again.
        const asked = background.mock.calls.length;
        repoIn(root, "clone");
        pass(POLL_EVERY_MS);
        await calledTimes(background, asked + 1);
        await settled();
        expect(wired.scans.repos()).toEqual([`${root}/clone`]);
        expect(watched()).toEqual([root]);
        return;
      }
      const into = then.includes("/group") ? at : root;
      await finds(wired, into, looked && into !== root);
    });

    it.each([
      { by: "a page's scan", own: false, rootOnly: false },
      { by: "a page's scan, one watch open", own: false, rootOnly: true },
      { by: "its own", own: true, rootOnly: false },
      { by: "its own, one watch open", own: true, rootOnly: true }
    ])("a folder come untold since the last one, by $by", async ({ own: byOwn, rootOnly }) => {
      const { wired, root, group, own } = await setUpRow(rootOnly);
      const come = mkdir(root, "come");
      await (byOwn ? own : wired.page)();
      const folders = [root, come, group, `${root}/other`];
      expect(wired.watched()).toEqual(rootOnly ? [root] : folders);
      expect(vi.getTimerCount()).toBe(rootOnly ? 1 : 0);
      await finds(wired, come, rootOnly);
    });

    // A page's that is late is told to no one till it answers.
    it.each([
      { place: "root", by: "a page's scan", own: false },
      { place: "inside", by: "a page's scan", own: false },
      { place: "root", by: "its own", own: true },
      { place: "inside", by: "its own", own: true }
    ] as const)("late, silent at $place, by $by", async ({ place, own: byOwn }) => {
      const { wired, root, group } = await setUpRow(false);
      const { disk, watched, heard, scans, background } = wired;
      const folders = [root, group, `${root}/other`];
      let answer!: () => void;
      disk.silent[place] = new Promise((resolve) => (answer = resolve));
      if (byOwn) {
        heard(root, null);
        pass(RESCAN_AFTER_MS);
        await calledTimes(background, 1);
      } else void scans.rescan();
      await settled();
      pass(2 * 60_000);
      await settled();
      expect(watched()).toEqual(byOwn ? [] : folders);

      answer();
      await settled();
      expect(watched()).toEqual(folders);
      expect(vi.getTimerCount()).toBe(0);
      await finds(wired, group, false);
    });

    it.each([
      { by: "a page's scan", byOwn: false },
      { by: "its own", byOwn: true }
    ])("one the platform does not watch stays polled, by $by", async ({ byOwn }) => {
      const { wired, group, own } = await setUpRow(false);
      const { failed, watched, page, comes, background, scans, log } = wired;
      failed(group, new Error("EIO"));
      await settled();
      await (byOwn ? own : page)();
      expect(watched()).toEqual([]);
      expect(vi.getTimerCount()).toBe(1);
      expect(log).toHaveBeenCalledTimes(1);
      const asked = background.mock.calls.length;
      const clone = await comes(group, "clone");
      pass(POLL_EVERY_MS);
      await calledTimes(background, asked + 1);
      await settled();
      expect(scans.repos()).toEqual([clone]);
    });
  });

  // What a scan found is on the list, whatever the watch was told of it.
  describe("a repository deleted since a scan found it", () => {
    const setUpIn = async (place: string) => {
      const root = scanDir();
      mkdir(root, "group");
      const wired = await asWired(root);
      const { scans, background, heard } = wired;
      const folder = `${root}${place}`;
      const goes = async (name: string) => {
        rmrf(`${folder}/${name}`);
        heard(folder, name);
        await settled();
      };
      /** One rescan is due, a minute from now, and finds `repos`. */
      const rescansFor = async (repos: string[]) => {
        const asked = background.mock.calls.length;
        expect(vi.getTimerCount()).toBe(1);
        pass(RESCAN_AFTER_MS);
        await calledTimes(background, asked + 1);
        await settled();
        expect(scans.repos()).toEqual(repos);
        expect(vi.getTimerCount()).toBe(0);
      };
      /** A Home page's scan, held once it has read the disk. */
      const held = async () => {
        let ends!: () => void;
        const end = new Promise<void>((resolve) => (ends = resolve));
        wired.disk.read = end;
        const scan = scans.rescan();
        await settled();
        return async () => {
          wired.disk.read = Promise.resolve();
          ends();
          await scan;
          await settled();
        };
      };
      return { ...wired, root, folder, goes, rescansFor, held };
    };
    const places = [
      { where: "the directory", place: "" },
      { where: "a folder in it", place: "/group" }
    ];

    it.each(
      places.flatMap((one) => [
        Object.assign({ how: "told without a name", named: false }, one),
        Object.assign({ how: "never told, by a page's scan", named: true }, one)
      ])
    )("rescans when it was $how, in $where", async ({ place, named }) => {
      const { folder, goes, rescansFor, page, heard, scans } = await setUpIn(place);
      const repo = repoIn(folder, "x");
      if (named) await page();
      else {
        heard(folder, null);
        await rescansFor([repo]);
      }
      expect(scans.repos()).toEqual([repo]);
      expect(vi.getTimerCount()).toBe(0);
      await goes("x");
      await rescansFor([]);
    });

    it.each(places)(
      "rescans when it came untold and went before the scan that saw it ended, in $where",
      async ({ place }) => {
        const { folder, goes, rescansFor, held, scans } = await setUpIn(place);
        const repo = repoIn(folder, "x");
        const ends = await held();
        await goes("x");
        await ends();
        expect(scans.repos()).toEqual([repo]);
        await rescansFor([]);
      }
    );

    it.each(places)(
      "rescans for one that was away as the scan read, and back before it ended, in $where",
      async ({ place }) => {
        const { root, folder, rescansFor, held, page, heard, scans } = await setUpIn(place);
        const repo = repoIn(folder, "x");
        heard(folder, "x");
        await settled();
        await rescansFor([repo]);
        fs.renameSync(repo, `${root}-away`);
        onTestFinished(() => rmrf(`${root}-away`));
        const ends = await held();
        fs.renameSync(`${root}-away`, repo);
        heard(folder, "x");
        heard(folder, "x");
        await settled();
        await ends();
        expect(scans.repos()).toEqual([]);
        await rescansFor([repo]);
        await page();
        expect(vi.getTimerCount()).toBe(0);
      }
    );

    it("rescans when it went as the watch was being opened, and a scan that ended meanwhile saw it", async () => {
      const root = scanDir();
      const group = mkdir(root, "group");
      const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async (dir) => scanOf(dir));
      const { watch, watched } = setUp({ rescan });
      const disk = deadDisk([group]);
      watch.watch([root]);
      await reaches(disk.held, 1);
      const repo = repoIn(group, "x");
      watch.saw(root, scanOf(root, [repo]));
      rmrf(repo);
      disk.back();
      await settled();
      expect(watched()).toEqual([root, group]);
      pass(RESCAN_AFTER_MS);
      await calledTimes(rescan, 2);
    });
  });

  // An event has the spelling whoever made or deleted the folder used, and a
  // scan the one the disk gives. As measured on macOS: exFAT gives `cafe\u0301`
  // and tells `caf\u00e9`; HFS+ tells the one as it comes, the other as it
  // goes; APFS tells `app` when that is what was deleted of its `App`.
  describe("a folder told in another spelling than the disk's", () => {
    const composed = "caf\u00e9";
    const decomposed = "cafe\u0301";

    /** A scan directory on a disk of its own ways, whatever the one the tests
     *  run on: it gives names as they are put there, and takes one for another
     *  where `reads` makes the same of them. */
    const onDiskThat = async (reads: (name: string) => string, names: string[] = []) => {
      const root = scanDir();
      /** Where each really is. */
      const real = new Map<string, string>();
      let made = 0;
      const put = (name: string) => void real.set(name, repoIn(root, `real${++made}`));
      const take = (name: string) => {
        rmrf(real.get(name)!);
        real.delete(name);
      };
      const rename = (from: string, to: string) => {
        real.set(to, real.get(from)!);
        real.delete(from);
      };
      for (const name of names) put(name);
      const { stat, readdir } = fs.promises;
      const at = (asked: unknown) => {
        const [name, ...below] = String(asked)
          .slice(root.length + 1)
          .split("/");
        if (!String(asked).startsWith(`${root}/`)) return String(asked);
        const found = [...real.keys()].find((one) => reads(one) === reads(name));
        return [found === undefined ? `${root}/none` : real.get(found)!, ...below].join("/");
      };
      const listing = vi.spyOn(fs.promises, "readdir").mockImplementation((async (
        asked: string,
        options?: { withFileTypes: boolean }
      ) => {
        if (asked !== root) return readdir(at(asked), options as never);
        return options?.withFileTypes
          ? [...real.keys()].map((name) => ({ name, isFile: () => false }))
          : [...real.keys()];
      }) as never);
      const looking = vi
        .spyOn(fs.promises, "stat")
        .mockImplementation(((asked: unknown, ...rest: [never]) =>
          stat(at(asked), ...rest)) as typeof stat);
      // For the search, which has them by name.
      syncBuiltinESMExports();
      onTestFinished(() => {
        listing.mockRestore();
        looking.mockRestore();
        syncBuiltinESMExports();
      });

      const identity = (folder: string) => {
        const { dev, ino, birthtimeNs } = fs.statSync(folder, { bigint: true });
        return `${dev}:${ino}:${birthtimeNs}`;
      };
      /** What is on it now, all repositories. */
      const scan = (): Scan => ({
        repos: [...real.keys()].map((name) => `${root}/${name}`),
        read: new Map([
          [
            root,
            {
              was: identity(root),
              inside: new Map([...real].map(([name, folder]) => [name, identity(folder)]))
            }
          ]
        ])
      });
      let listed: readonly string[] = [];
      const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async () => {
        const found = scan();
        listed = found.repos;
        return found;
      });
      const { watch, heard } = setUp({ rescan });
      watch.watch([root]);
      await calledTimes(rescan, 1);
      await settled();
      listing.mockClear();
      const tells = async (...told: string[]) => {
        for (const name of told) heard(root, name);
        await settled();
      };
      /** One rescan is due, finds `found`, and has no other follow. */
      const rescansOnceFor = async (...found: string[]) => {
        const asked = rescan.mock.calls.length;
        expect(vi.getTimerCount()).toBe(1);
        pass(RESCAN_AFTER_MS);
        await calledTimes(rescan, asked + 1);
        await settled();
        expect(listed).toEqual(found.map((name) => `${root}/${name}`));
        expect(vi.getTimerCount()).toBe(0);
      };
      return {
        root,
        watch,
        rescan,
        listing,
        looking,
        scan,
        put,
        take,
        rename,
        tells,
        rescansOnceFor
      };
    };

    const spellings = [
      { disk: decomposed, comes: composed, goes: composed, as: "composed both times" },
      { disk: decomposed, comes: decomposed, goes: composed, as: "composed as it goes" },
      { disk: "App", comes: "App", goes: "app", as: "in another case as it goes" }
    ];

    it.each(spellings)(
      "rescans once as it comes, and once as it goes, told $as",
      async ({ disk, comes, goes }) => {
        const { put, take, tells, rescansOnceFor } = await onDiskThat(alike);
        put(disk);
        await tells(comes);
        await rescansOnceFor(disk);
        take(disk);
        await tells(goes);
        await rescansOnceFor();
      }
    );

    it.each(spellings)("rescans when only a scan has told of it, told $as", async (one) => {
      const { root, watch, scan, put, take, tells, rescansOnceFor } = await onDiskThat(alike);
      put(one.disk);
      watch.saw(root, scan());
      await settled();
      expect(vi.getTimerCount()).toBe(0);
      take(one.disk);
      await tells(one.goes);
      await rescansOnceFor();
    });

    it("rescans again when it goes while the rescan that has read it goes on", async () => {
      const { rescan, scan, put, take, tells, rescansOnceFor } = await onDiskThat(alike);
      put(decomposed);
      await tells(composed);
      let ends!: () => void;
      rescan.mockImplementationOnce(async () => {
        const found = scan();
        await new Promise<void>((resolve) => (ends = resolve));
        return found;
      });
      pass(RESCAN_AFTER_MS);
      await calledTimes(rescan, 2);
      take(decomposed);
      await tells(composed);
      ends();
      await settled();
      await rescansOnceFor();
    });

    it("rescans once for one renamed by case alone, and once as it goes after", async () => {
      const { take, rename, tells, rescansOnceFor } = await onDiskThat(alike, ["App"]);
      rename("App", "app");
      await tells("App", "app");
      await rescansOnceFor("app");
      take("app");
      await tells("APP");
      await rescansOnceFor();
    });

    it("rescans for none renamed by case alone that a page's scan has seen since", async () => {
      const { root, watch, rescan, scan, rename, take, tells, rescansOnceFor } = await onDiskThat(
        alike,
        ["App"]
      );
      rename("App", "app");
      watch.saw(root, scan());
      await settled();
      expect(vi.getTimerCount()).toBe(0);
      expect(rescan).toHaveBeenCalledTimes(1);
      take("app");
      await tells("app");
      await rescansOnceFor();
    });

    it.each([
      { what: "composition", one: composed, other: decomposed },
      { what: "case", one: "App", other: "app" }
    ])(
      "takes two whose names differ by $what alone for two, where the disk does",
      async ({ one, other }) => {
        const { put, take, tells, rescansOnceFor } = await onDiskThat(exact, [one]);
        put(other);
        await tells(other);
        await rescansOnceFor(one, other);
        // Neither came or went.
        await tells(one, other);
        expect(vi.getTimerCount()).toBe(0);
        take(one);
        await tells(one);
        await rescansOnceFor(other);
        put(one);
        await tells(one);
        await rescansOnceFor(other, one);
        take(other);
        await tells(other);
        await rescansOnceFor(one);
      }
    );

    it("rescans once for one told by a name the disk does not give, as Windows' short ones", async () => {
      const { put, tells, rescansOnceFor } = await onDiskThat(short);
      put("Program Files");
      await tells("PROGRA~1");
      await rescansOnceFor("Program Files");
    });

    it("reads the directory anew for no folder it knows, nor for a file, nor for what a scan alone has told of", async () => {
      const { root, watch, scan, put, take, tells, listing } = await onDiskThat(alike, ["App"]);
      await tells("App", "notes.txt");
      put("untold");
      watch.saw(root, scan());
      await settled();
      take("App");
      watch.saw(root, scan());
      await settled();
      expect(listing).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("looks at no folder but the one told of", async () => {
      const { root, put, tells, looking } = await onDiskThat(alike, ["other"]);
      put(decomposed);
      looking.mockClear();
      await tells(composed);
      expect(looking).toHaveBeenCalled();
      expect(looking.mock.calls.map(([asked]) => asked)).not.toContain(`${root}/other`);
    });

    it("rescans once for one that came to a directory it cannot read just then", async () => {
      const { put, listing, tells, rescansOnceFor } = await onDiskThat(alike);
      put(decomposed);
      listing.mockRejectedValueOnce(new Error("EACCES"));
      await tells(composed);
      await rescansOnceFor(decomposed);
    });

    it.each([
      { disk: decomposed, told: composed },
      { disk: "Code", told: "code" }
    ])("hears of the directory itself, $disk, told as $told", async ({ disk, told }) => {
      const above = scanDir();
      const root = mkdir(above, disk);
      const { watch, heard, scanned } = setUp();
      watch.watch([root]);
      await scanned(1);
      fs.renameSync(root, `${above}/aside`);
      mkdir(root);
      heard(root, told, true);
      await settled();
      pass(RESCAN_AFTER_MS);
      await scanned(2);
    });
  });

  it("applies a scan that ended while the watches were being opened once they are", async () => {
    const root = scanDir();
    const group = mkdir(root, "group");
    const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async (dir) => scanOf(dir));
    const { watch, watched, heard } = setUp({ rescan });
    const disk = deadDisk([group]);
    watch.watch([root]);
    await reaches(disk.held, 1);
    const ext = mkdir(root, "ext");
    watch.saw(root, scanOf(root));
    disk.back();
    await settled();
    expect(watched()).toEqual([root, ext, group]);
    expect(vi.getTimerCount()).toBe(0);

    repoIn(ext, "clone");
    heard(ext, "clone");
    await settled();
    pass(RESCAN_AFTER_MS);
    await calledTimes(rescan, 2);
  });

  it("rescans for nothing a folder no longer watched told of last", async () => {
    const root = scanDir();
    const group = mkdir(root, "group");
    const { watch, watched, heard } = setUp({ rescan: async (dir) => scanOf(dir) });
    watch.watch([root]);
    await settled();
    const x = mkdir(group, "x");
    const disk = deadDisk([x]);
    heard(group, "x");
    await reaches(disk.held, 1);
    // A repository by now.
    watch.saw(root, scanOf(root, [group]));
    await settled();
    expect(watched()).toEqual([root]);
    disk.back();
    await settled();
    expect(vi.getTimerCount()).toBe(0);
  });

  // A clone just begun is a plain folder to the scan, and on the last level
  // nothing tells of its `.git`.
  it("rescans for a folder told of only after a page's scan has found it", async () => {
    const root = scanDir();
    const group = mkdir(root, "group");
    const { page, heard, background, scans } = await asWired(root);
    const app = mkdir(group, "app");
    await page();
    mkdir(app, ".git");
    heard(group, "app");
    await settled();
    pass(RESCAN_AFTER_MS);
    await calledTimes(background, 1);
    await settled();
    expect(scans.repos()).toEqual([app]);
  });

  it("rescans no more than twice for a folder the scans do not see", async () => {
    const root = scanDir();
    const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async (dir) => {
      const { repos, read } = scanOf(dir);
      const { was } = read.get(dir)!;
      return { repos, read: new Map([[dir, { was, inside: new Map() }]]) };
    });
    const { watch, heard } = setUp({ rescan });
    watch.watch([root]);
    await calledTimes(rescan, 1);
    await settled();
    mkdir(root, "x");
    heard(root, "x");
    await settled();
    await passLooking(RESCAN_AFTER_MS * 10);
    expect(rescan.mock.calls.length).toBeLessThanOrEqual(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("watches the folder that took the place a link in the directory leads to, once a page's scan has seen it", async () => {
    // By a folder above it renamed and made anew.
    const [above, root] = [mkdir(scanDir(), "above"), mkdir(scanDir(), "code")];
    const real = mkdir(above, "group");
    const group = `${root}/group`;
    fs.symlinkSync(real, group, "junction");
    const { scans, background, page, comes } = await asWired(root);
    fs.renameSync(above, `${scanDir()}/moved`);
    // What it holds is spelled as before.
    repoIn(real, "a");
    await page();
    expect(background).not.toHaveBeenCalled();
    await comes(group, "cloned");
    pass(RESCAN_AFTER_MS);
    await calledTimes(background, 1);
    await settled();
    expect(scans.repos().toSorted()).toEqual([`${group}/a`, `${group}/cloned`]);
  });

  it("polls a directory a page's scan found not to be there, though its watch was not told", async () => {
    const root = mkdir(scanDir(), "code");
    const { background, page, log, watched } = await asWired(root);
    fs.rmdirSync(root);
    await page();
    expect(watched()).toEqual([]);
    expect(log).toHaveBeenCalledTimes(1);
    pass(POLL_EVERY_MS);
    await calledTimes(background, 1);
  });

  it("leaves no watch and no timer for a directory taken out, nor for any once disposed of", async () => {
    const [watchedDir, waitingDir, polledDir, kept] = [scanDir(), scanDir(), scanDir(), scanDir()];
    // No git asked, whose client leaves timers of its own.
    const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async (dir) => scanOf(dir));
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

  it.each([
    { how: "as the app watches them here", rootOnly: undefined },
    { how: "with one watch open", rootOnly: true }
  ])(
    "finds real folders in the directory and right below it, none in a repository, $how",
    async ({ rootOnly }) => {
      const root = scanDir();
      const app = repoIn(root, "app");
      const group = mkdir(root, "group");
      const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async (dir) => scanOf(dir, [app]));
      const { watch, log } = setUp({ rescan, ...onDisk, rootOnly });
      watch.watch([root]);
      await calledTimes(rescan, 1);
      await settled();

      mkdir(app, "src", "deeper");
      await platformTells();
      await passHearing(LOOK_EVERY_MS + RESCAN_AFTER_MS);
      expect(rescan).toHaveBeenCalledTimes(1);

      /** Wait for the rescan `times` in all, and no longer than it may take
       *  where the folders below are looked at. */
      const rescanned = async (times: number) => {
        await platformTells();
        const there = () => rescan.mock.calls.length >= times;
        await passHearing(LOOK_EVERY_MS + RESCAN_AFTER_MS + 5000, there);
        expect(rescan).toHaveBeenCalledTimes(times);
      };
      repoIn(root, "cloned");
      await rescanned(2);
      repoIn(group, "cloned");
      await rescanned(3);
      expect(log).not.toHaveBeenCalled();
    }
  );

  it("hears of what comes where a scan directory that is a link leads since, once a page's scan has followed it", async () => {
    const base = scanDir();
    const root = `${base}/code`;
    const [one, other] = [mkdir(base, "one"), mkdir(base, "other")];
    fs.symlinkSync(one, root, "junction");
    const { scans, background, page } = await asWired(root, onDisk);
    await platformTells();

    fs.unlinkSync(root);
    fs.symlinkSync(other, root, "junction");
    await page();
    await platformTells();
    repoIn(other, "cloned");
    await platformTells();
    pass(RESCAN_AFTER_MS);
    await calledTimes(background, 1);
    await settled();
    expect(scans.repos()).toEqual([`${root}/cloned`]);
  });

  it("hears again of what comes to a linked disk that was away for one of a page's scans", async () => {
    const [disk, root] = [mkdir(scanDir(), "disk"), scanDir()];
    fs.symlinkSync(disk, `${root}/ext`, "junction");
    const { scans, page } = await asWired(root, onDisk);
    await platformTells();

    fs.renameSync(disk, `${disk}-away`);
    await page();
    await platformTells(100);
    fs.renameSync(`${disk}-away`, disk);
    await page();
    await platformTells(100);
    // Past the rescan its own watch may have asked for as it went.
    await passHearing(RESCAN_AFTER_MS + 5000);
    repoIn(disk, "new");
    await platformTells();
    const listed = () => scans.repos().includes(`${root}/ext/new`);
    await passHearing(LOOK_EVERY_MS + RESCAN_AFTER_MS + 5000, listed);
    expect(scans.repos()).toEqual([`${root}/ext/new`]);
  });

  it("keeps no one from renaming or deleting a folder it watches, or the directory", async () => {
    const root = scanDir();
    const dir = mkdir(root, "code");
    const group = mkdir(dir, "group");
    mkdir(dir, "other");
    const rescan = vi.fn<ScanDirWatchDeps["rescan"]>(async (one) => scanOf(one));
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
