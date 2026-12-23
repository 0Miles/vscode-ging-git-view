/* The watch on the scan directories (#766, ADR-0047): for as long as the app
 * runs, a repository cloned under one is found without a Home page asking.
 * Shallow and slow on purpose — a non-recursive watch on each folder a scan
 * read, which no repository is, and one rescan a minute at most for whatever
 * came or went in it since. A directory that cannot be watched is rescanned every
 * five minutes instead. What it misses, the scan as a Home page shows (#765)
 * finds. */

import * as fs from "node:fs";
import * as path from "node:path";

import { answerBy, evalPromises } from "@ging/core/backend/utils/promise";
import type { HostLogger } from "@ging/core/host/ports";

import type { FoldersRead } from "./scanDirectories";

/** How long after the first folder came or went in a scan directory it is
 *  rescanned: whatever else does by then is found by the same scan. */
export const RESCAN_AFTER_MS = 60_000;

/** How often the folders no watch is open on are looked at. */
export const LOOK_EVERY_MS = 20_000;

/** How often a scan directory that is not watched is rescanned. */
export const POLL_EVERY_MS = 5 * 60_000;

/** How long a scan, and then opening the watches or a look, may take before
 *  the directory counts as one that does not answer: it may never. */
const SCAN_WITHIN_MS = 2 * 60_000;
const WATCH_WITHIN_MS = 15_000;

export type ScanDirWatch = {
  /** Watch `dirs`, and none but them, from now on. A directory not watched
   *  before is scanned, unless it has been, so a new tab has its repositories
   *  to show from the first. */
  watch(dirs: readonly string[]): void;
  /** Watch nothing, whatever `watch` is told after. */
  dispose(): void;
};

/** Watch what is directly in `folder`. `onEvent` is told the name of an entry
 *  — null when the platform does not say — and whether it came or went, or
 *  only `changed`. Throws when it cannot; `onError` is told when it no longer
 *  can. */
export type WatchFolder = (
  folder: string,
  onEvent: (name: string | null, changed: boolean) => void,
  onError: (error: unknown) => void
) => { close(): void };

/** What a scan found: the repositories, and the folders it read for them, by
 *  path as it spells them, each with the names of the folders it saw in it. */
export type Scan = { repos: readonly string[]; read: FoldersRead };

export type ScanDirWatchDeps = {
  /** What the scan of `dir` under way or done already found, or one now. It
   *  may never answer. */
  scanned: (dir: string) => Promise<Scan>;
  /** Scan `dir` again, and keep what it finds for the Home pages. Asked while
   *  a scan of it is under way, it starts none beside that one; it may never
   *  answer. */
  rescan: (dir: string) => Promise<Scan>;
  logger: Pick<HostLogger, "log">;
  watchFolder?: WatchFolder;
  /** Whether a watch is open on the scan directory alone, and the folders in
   *  it are looked at every `LOOK_EVERY_MS`. On Windows a folder cannot be
   *  renamed while anything has a folder in it open, as a watch does: one on
   *  each would keep the user from renaming their directory. */
  rootOnly?: boolean;
};

/** Which folder a path names — one deleted and made anew is another, though
 *  at the same path — or null when it names none. */
type FolderIdentity = string | null;

/** A folder a watch is open on. */
type WatchedFolder = {
  watcher: { close(): void };
  /** The folder it was when that began. */
  was: FolderIdentity;
  /** The folders in it, as read once the watch was open and as heard of
   *  since: never read anew, or one that came meanwhile would be taken for
   *  known before its event is. */
  inside: Promise<Map<string, FolderIdentity>>;
  /** Whether it is still there is being looked at. */
  looking: boolean;
  /** Why the watch failed, once it did. */
  error?: unknown;
};

/** A scan directory. */
type ScanDir = {
  dir: string;
  /** By path: itself, and the folders below it a scan reads. */
  folders: Map<string, WatchedFolder>;
  /** Those of them no watch is open on, as the last scan saw them. */
  unwatched: FoldersRead;
  /** The rescan waiting for `RESCAN_AFTER_MS` to pass. */
  waiting: NodeJS.Timeout | null;
  /** Rescans it every `POLL_EVERY_MS`, while it is not watched. */
  polling: NodeJS.Timeout | null;
  /** It could not be watched, and is not tried again. */
  unwatchable: boolean;
  /** A rescan is under way; and another was asked for meanwhile. */
  running: boolean;
  again: boolean;
  /** Its folders are still being looked at, past `WATCH_WITHIN_MS`: no scan
   *  looks at them beside that. */
  stuck: boolean;
  /** No scan directory any more. */
  gone: boolean;
};

const watchFolderOnDisk: WatchFolder = (folder, onEvent, onError) => {
  const watcher = fs.watch(folder, (event, name) => onEvent(name, event === "change"));
  watcher.on("error", onError);
  return watcher;
};

/** The folder at `at`, through a link as the scan reads it, or the `.git`
 *  there, which may be a file. */
async function identityOf(at: string): Promise<FolderIdentity> {
  const stat = await fs.promises.stat(at, { bigint: true }).catch(() => null);
  if (stat === null || !(stat.isDirectory() || path.posix.basename(at) === ".git")) return null;
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

/** The folders directly in `folder`, by name, and its `.git`; none when it
 *  cannot be read. One look at a time: one on a disk that does not answer
 *  holds one of the few threads every read of the disk shares, for good. */
async function foldersIn(folder: string): Promise<Map<string, FolderIdentity>> {
  const entries = await fs.promises.readdir(folder, { withFileTypes: true }).catch(() => []);
  const found = await evalPromises(
    entries.filter((entry) => !entry.isFile() || entry.name === ".git"),
    1,
    async ({ name }) => [name, await identityOf(path.posix.join(folder, name))] as const
  );
  return new Map(found.filter(([, identity]) => identity !== null));
}

/** Whether the folders `inside` one are those a scan `saw` in it. No clock is
 *  asked: a disk's own may not be the app's. */
const asSeen = (inside: Map<string, FolderIdentity>, saw: readonly string[]): boolean =>
  inside.size === saw.length && saw.every((name) => inside.has(name));

/** Watch `folder` no more. */
function close(at: ScanDir, folder: string): void {
  at.folders.get(folder)?.watcher.close();
  at.folders.delete(folder);
}

export function createScanDirWatch({
  scanned,
  rescan,
  logger,
  watchFolder = watchFolderOnDisk,
  rootOnly = process.platform === "win32"
}: ScanDirWatchDeps): ScanDirWatch {
  const scanDirs = new Map<string, ScanDir>();
  /** The next look at the folders no watch is open on. */
  let nextLook: NodeJS.Timeout | null = null;
  /** One is under way: of all of them together, for each may hold a thread. */
  let lookingAtAll = false;
  let disposed = false;

  /** Have the folders no watch is open on looked at in a while, if there are
   *  any. */
  const lookLater = () => {
    if ([...scanDirs.values()].some((at) => at.unwatched.size > 0)) {
      if (!lookingAtAll) nextLook ??= setTimeout(() => void lookAtAll(), LOOK_EVERY_MS);
    } else if (nextLook !== null) {
      clearTimeout(nextLook);
      nextLook = null;
    }
  };

  /** Neither watch nor look at any folder of `at`. */
  const closeAll = (at: ScanDir) => {
    for (const folder of at.folders.keys()) close(at, folder);
    at.unwatched = new Map();
    lookLater();
  };

  /** Rescan `at` once a minute has passed since the first change. */
  const rescanLater = (at: ScanDir) => {
    if (at.gone) return;
    at.waiting ??= setTimeout(() => {
      at.waiting = null;
      void run(at, rescan);
    }, RESCAN_AFTER_MS);
  };

  const poll = (at: ScanDir) => {
    closeAll(at);
    at.polling ??= setInterval(() => void run(at, rescan), POLL_EVERY_MS);
  };

  /** `at` cannot be watched: polled instead, for as long as the app runs. */
  const giveUp = (at: ScanDir, why: string) => {
    if (at.gone || at.unwatchable) return;
    at.unwatchable = true;
    logger.log(
      `scan directories: cannot watch ${at.dir}, rescanning it every ` +
        `${POLL_EVERY_MS / 60_000} minutes instead: ${why}`
    );
    poll(at);
  };

  /** Look whether the folders of `at` no watch is open on are as the last scan
   *  saw them. */
  const lookAt = async (at: ScanDir): Promise<void> => {
    const { unwatched } = at;
    // A rescan sees for itself.
    if (at.running || at.waiting !== null) return;
    const looks = evalPromises([...unwatched], 1, async ([folder, saw]) =>
      asSeen(await foldersIn(folder), saw)
    );
    const same = await answerBy(Date.now() + WATCH_WITHIN_MS, looks);
    if (same === null) {
      giveUp(at, "it did not answer in time");
      // No other is begun beside it.
      await looks;
    } else if (at.unwatched === unwatched && same.includes(false)) rescanLater(at);
  };

  const lookAtAll = async (): Promise<void> => {
    nextLook = null;
    lookingAtAll = true;
    await evalPromises([...scanDirs.values()], 1, lookAt);
    lookingAtAll = false;
    lookLater();
  };

  /** `folder` may be there no more, or be another one: then the watch is on
   *  the one that went. Nothing but its own watch tells of the scan directory
   *  itself. One look at a time: on Windows a folder deleted tells its watch
   *  so without end (#515). */
  const lookAgain = async (at: ScanDir, folder: string, error?: unknown) => {
    const watched = at.folders.get(folder);
    if (watched === undefined) return;
    watched.error ??= error;
    if (watched.looking) return;
    watched.looking = true;
    const now = await identityOf(folder);
    watched.looking = false;
    if (at.folders.get(folder) !== watched) return;
    if (now === watched.was) {
      if (watched.error !== undefined) giveUp(at, `${folder}: ${String(watched.error)}`);
      return;
    }
    if (folder === at.dir && now === null) giveUp(at, "the folder is not there");
    else close(at, folder);
    rescanLater(at);
  };

  /** What the watch on `folder` told. */
  const told = async (at: ScanDir, folder: string, name: string | null, changed: boolean) => {
    const watched = at.folders.get(folder);
    if (watched === undefined) return;
    if (name === null) {
      rescanLater(at);
      return;
    }
    // Of the folder itself: by its path on Windows (#515), by its name
    // elsewhere, which a folder in it may have too.
    if (path.isAbsolute(name)) {
      await lookAgain(at, folder);
      return;
    }
    if (changed) {
      if (name === path.posix.basename(folder)) await lookAgain(at, folder);
      return;
    }
    const inside = await watched.inside;
    const now = await identityOf(path.posix.join(folder, name));
    if (at.folders.get(folder) !== watched) return;
    // A file, or a folder that is still the one it was.
    if (now === (inside.get(name) ?? null)) {
      if (now === null) await lookAgain(at, folder);
      return;
    }
    if (now === null) inside.delete(name);
    else inside.set(name, now);
    rescanLater(at);
  };

  /** Watch `folder`, which a scan read and `saw` those folders in, if no watch
   *  is open on it: what came or went before one was is rescanned for. */
  const watchOne = async (at: ScanDir, folder: string, saw: readonly string[]): Promise<void> => {
    if (at.gone || at.unwatchable) return;
    const was = await identityOf(folder);
    if (at.gone || at.unwatchable) return;
    // Deleted and made anew: the watch open is on the one deleted.
    if (at.folders.get(folder)?.was !== was) close(at, folder);
    if (at.folders.has(folder)) return;
    if (was === null) {
      if (folder === at.dir) giveUp(at, "the folder is not there");
      else rescanLater(at);
      return;
    }
    let watcher: WatchedFolder["watcher"];
    try {
      watcher = watchFolder(
        folder,
        (name, changed) => void told(at, folder, name, changed),
        (error) => void lookAgain(at, folder, error)
      );
    } catch (e) {
      if ((await identityOf(folder)) === was) giveUp(at, `${folder}: ${String(e)}`);
      else rescanLater(at);
      return;
    }
    const inside = foldersIn(folder);
    at.folders.set(folder, { watcher, was, inside, looking: false });
    if (!asSeen(await inside, saw)) rescanLater(at);
  };

  /** Watch the folders in `at` that the scan read, and no longer others.
   *  Nothing in a repository is: a scan directory that is one itself is
   *  polled, till it is one no more. */
  const sync = async (at: ScanDir, { repos, read }: Scan): Promise<void> => {
    if (at.gone || at.unwatchable) return;
    if (repos.includes(at.dir)) {
      poll(at);
      return;
    }
    if (!read.has(at.dir)) {
      giveUp(at, "it cannot be read");
      return;
    }
    if (at.polling !== null) clearInterval(at.polling);
    at.polling = null;
    for (const folder of at.folders.keys()) if (!read.has(folder)) close(at, folder);
    const toWatch = ([folder]: [string, unknown]) => !rootOnly || folder === at.dir;
    at.unwatched = new Map([...read].filter((one) => !toWatch(one)));
    lookLater();
    // One at a time, as `foldersIn`.
    await evalPromises([...read].filter(toWatch), 1, ([folder, saw]) => watchOne(at, folder, saw));
  };

  /** Scan `at`, and only once that has answered look at its folders to watch
   *  them: on a disk that does not answer, each would hold threads of its own
   *  beside the other's. */
  const run = async (at: ScanDir, scan: ScanDirWatchDeps["rescan"]): Promise<void> => {
    if (at.gone || at.stuck) return;
    if (at.running) {
      at.again = true;
      return;
    }
    at.running = true;
    try {
      const found = await answerBy(Date.now() + SCAN_WITHIN_MS, scan(at.dir));
      if (found === null) giveUp(at, "it did not answer in time");
      else {
        const synced = sync(at, found).then(() => true);
        if ((await answerBy(Date.now() + WATCH_WITHIN_MS, synced)) === null) {
          at.stuck = true;
          void synced.then(() => (at.stuck = false));
          giveUp(at, "it did not answer in time");
        }
      }
    } catch (e) {
      giveUp(at, String(e));
    }
    at.running = false;
    if (!at.again) return;
    at.again = false;
    void run(at, rescan);
  };

  const forget = (at: ScanDir) => {
    at.gone = true;
    scanDirs.delete(at.dir);
    closeAll(at);
    if (at.waiting !== null) clearTimeout(at.waiting);
    if (at.polling !== null) clearInterval(at.polling);
  };

  const watch = (dirs: readonly string[]) => {
    if (disposed) return;
    for (const at of scanDirs.values()) if (!dirs.includes(at.dir)) forget(at);
    for (const dir of dirs) {
      if (scanDirs.has(dir)) continue;
      const at: ScanDir = {
        dir,
        folders: new Map(),
        unwatched: new Map(),
        waiting: null,
        polling: null,
        unwatchable: false,
        running: false,
        again: false,
        stuck: false,
        gone: false
      };
      scanDirs.set(dir, at);
      void run(at, scanned);
    }
  };

  return {
    watch,
    dispose: () => {
      watch([]);
      disposed = true;
    }
  };
}
