/* The watch on the scan directories (#766, ADR-0047): for as long as the app
 * runs, a repository cloned under one is found without a Home page asking.
 * Shallow and slow on purpose — a non-recursive watch on each folder a scan
 * reads, repositories left out, and one rescan a minute at most for whatever
 * came or went in it. A directory that cannot be watched is rescanned every
 * five minutes instead. What it misses, the scan as a Home page shows (#765)
 * finds. */

import * as fs from "node:fs";
import * as path from "node:path";

import { answerBy, evalPromises } from "@ging/core/backend/utils/promise";
import type { HostLogger } from "@ging/core/host/ports";

/** How long after the first folder came or went in a scan directory it is
 *  rescanned: whatever else does by then is found by the same scan. */
export const RESCAN_AFTER_MS = 60_000;

/** How often a scan directory that cannot be watched is rescanned. */
export const POLL_EVERY_MS = 5 * 60_000;

/** How long a directory's folders may take to be looked at, and watched,
 *  before it counts as one that cannot be, as the repository's watcher waits
 *  (#621): `fs.watch` on a share that does not answer would freeze every
 *  window. */
const LOOK_WITHIN_MS = 15_000;

/** How long a rescan is waited for: on a disk that does not answer it never
 *  ends, and what is heard of or polled after must still ask for another. */
const RESCAN_WITHIN_MS = 2 * 60_000;

/** How many of a folder's entries are looked at at once, as a scan does. */
const LOOKED_AT_AT_ONCE = 2;

export type ScanDirWatch = {
  /** Watch `dirs`, and none but them, from now on. A directory not watched
   *  before is scanned once it is, so a new tab has its repositories to
   *  show from the first. */
  watch(dirs: readonly string[]): void;
  /** Watch nothing, whatever `watch` is told after. */
  dispose(): void;
};

/** Watch what is directly in `folder`. `onEntry` is told the name of what
 *  came or went there; null when the platform does not say. Throws when it
 *  cannot; `onError` is told when it no longer can. */
export type WatchFolder = (
  folder: string,
  onEntry: (name: string | null) => void,
  onError: (error: unknown) => void
) => { close(): void };

export type ScanDirWatchDeps = {
  /** How many folders below a scan directory a scan looks into. */
  depth: number;
  /** Scan `dir` again, and keep what it finds for the Home pages: the
   *  repositories found. Asked again while it is under way, it scans once
   *  more after; it may never answer. */
  rescan: (dir: string) => Promise<readonly string[]>;
  logger: Pick<HostLogger, "log" | "logError">;
  watchFolder?: WatchFolder;
};

/** Which folder a path names — one deleted and made anew is another, though
 *  at the same path — or null when it names none. */
type FolderIdentity = string | null;

/** A folder watched: its watch, the folder it was when that was opened, and
 *  the folders in it as last seen. */
type WatchedFolder = {
  watcher: { close(): void };
  was: FolderIdentity;
  inside: Map<string, FolderIdentity>;
};

/** A scan directory. */
type ScanDir = {
  dir: string;
  /** By path: itself, and the folders below it a scan reads. */
  folders: Map<string, WatchedFolder>;
  /** The rescan waiting for `RESCAN_AFTER_MS` to pass. */
  waiting: NodeJS.Timeout | null;
  /** Rescans it every `POLL_EVERY_MS`, once it cannot be watched. */
  polling: NodeJS.Timeout | null;
  /** A rescan is under way; and another was asked for meanwhile. */
  running: boolean;
  again: boolean;
  /** No scan directory any more. */
  gone: boolean;
};

const watchFolderOnDisk: WatchFolder = (folder, onEntry, onError) => {
  // "change" is of what an entry holds, not of its coming or going; with no
  // name, it says that events were lost.
  const watcher = fs.watch(folder, (event, name) => {
    if (event === "rename" || name === null) onEntry(name);
  });
  watcher.on("error", onError);
  return watcher;
};

/** The folder at `at`, through a link as the scan reads it. */
async function identityOf(at: string): Promise<FolderIdentity> {
  const stat = await fs.promises.stat(at, { bigint: true }).catch(() => null);
  return stat?.isDirectory() ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : null;
}

/** The folders directly in `folder`, by name; none when it cannot be read. */
async function foldersIn(folder: string): Promise<Map<string, FolderIdentity>> {
  const names = await fs.promises.readdir(folder).catch(() => []);
  const found = await evalPromises(
    names,
    LOOKED_AT_AT_ONCE,
    async (name) => [name, await identityOf(path.posix.join(folder, name))] as const
  );
  return new Map(found.filter(([, identity]) => identity !== null));
}

/** Close the watch on `folder`, if there is one. */
function close(at: ScanDir, folder: string): void {
  at.folders.get(folder)?.watcher.close();
  at.folders.delete(folder);
}

function closeAll(at: ScanDir): void {
  for (const folder of at.folders.keys()) close(at, folder);
}

export function createScanDirWatch({
  depth,
  rescan,
  logger,
  watchFolder = watchFolderOnDisk
}: ScanDirWatchDeps): ScanDirWatch {
  const scanDirs = new Map<string, ScanDir>();
  let disposed = false;

  /** Rescan `at` once a minute has passed since the first change. */
  const rescanLater = (at: ScanDir) => {
    if (at.gone) return;
    at.waiting ??= setTimeout(() => {
      at.waiting = null;
      void run(at);
    }, RESCAN_AFTER_MS);
  };

  /** `at` cannot be watched: poll it instead, for as long as the app runs.
   *  Nothing failed for the user, who may only have taken a disk out. */
  const poll = (at: ScanDir, why: string) => {
    if (at.gone || at.polling !== null) return;
    logger.log(
      `scan directories: cannot watch ${at.dir}, rescanning it every ` +
        `${POLL_EVERY_MS / 60_000} minutes instead: ${why}`
    );
    closeAll(at);
    at.polling = setInterval(() => void run(at), POLL_EVERY_MS);
  };

  /** A watched folder is there no more: its watch is closed. Nothing but
   *  its own watch tells of the scan directory itself. */
  const folderGone = (at: ScanDir, folder: string) => {
    if (folder === at.dir) {
      poll(at, "the folder is not there");
      return;
    }
    close(at, folder);
    rescanLater(at);
  };

  /** Something named `name` came or went in `folder`. */
  const entryChanged = async (at: ScanDir, folder: string, name: string | null) => {
    const watched = at.folders.get(folder);
    if (watched === undefined) return;
    if (name === null) {
      rescanLater(at);
      return;
    }
    const now = await identityOf(path.posix.join(folder, name));
    // A folder deleted tells its own watch too, by its own name.
    const there = now !== null || (await identityOf(folder)) !== null;
    if (at.folders.get(folder) !== watched) return;
    if (!there) {
      folderGone(at, folder);
      return;
    }
    // A file, or a folder that is still the one it was.
    if (now === (watched.inside.get(name) ?? null)) return;
    if (now === null) watched.inside.delete(name);
    else watched.inside.set(name, now);
    rescanLater(at);
  };

  const watchFailed = async (at: ScanDir, folder: string, error: unknown) => {
    const there = (await identityOf(folder)) !== null;
    if (at.gone) return;
    if (there) poll(at, `${folder}: ${String(error)}`);
    else folderGone(at, folder);
  };

  /** Watch `folder` — the one `was` names — and the folders a scan reads down
   *  to `levels` in all, each watched before it is read so that nothing comes
   *  in between unseen. `reached` is told each one. */
  const watchFrom = async (
    at: ScanDir,
    folder: string,
    was: FolderIdentity,
    levels: number,
    reached: Set<string>
  ): Promise<void> => {
    if (at.gone || at.polling !== null) return;
    reached.add(folder);
    // Deleted and made anew: the watch open is on the one deleted.
    if (at.folders.get(folder)?.was !== was) close(at, folder);
    let watched = at.folders.get(folder);
    if (watched === undefined) {
      try {
        watched = {
          watcher: watchFolder(
            folder,
            (name) => void entryChanged(at, folder, name),
            (error) => void watchFailed(at, folder, error)
          ),
          was,
          inside: new Map()
        };
      } catch (e) {
        await watchFailed(at, folder, e);
        return;
      }
      at.folders.set(folder, watched);
    }
    const inside = await foldersIn(folder);
    watched.inside = inside;
    if (levels <= 1) return;
    await evalPromises([...inside], LOOKED_AT_AT_ONCE, async ([name, identity]) => {
      const below = path.posix.join(folder, name);
      // What has a `.git` is taken for a repository, as the scan takes it.
      if (name === ".git" || (await fs.promises.stat(`${below}/.git`).catch(() => null))) return;
      await watchFrom(at, below, identity, levels - 1, reached);
    });
  };

  /** Bring what is watched of `at` up to date with its folders. */
  const syncFolders = async (at: ScanDir): Promise<void> => {
    const identity = await identityOf(at.dir);
    if (identity === null) {
      poll(at, "the folder is not there");
      return;
    }
    const reached = new Set<string>();
    await watchFrom(at, at.dir, identity, Math.max(1, depth), reached);
    for (const folder of at.folders.keys()) if (!reached.has(folder)) close(at, folder);
  };

  /** Rescan `at`. Nothing in a repository is watched: a scan directory may be
   *  one, or a folder of one, which has no `.git` to tell by. */
  const scan = async (at: ScanDir): Promise<void> => {
    try {
      const repos = await rescan(at.dir);
      for (const folder of at.folders.keys()) {
        if (repos.some((repo) => folder === repo || folder.startsWith(`${repo}/`))) {
          close(at, folder);
        }
      }
    } catch (e) {
      logger.logError(`scan directories: rescanning ${at.dir} failed: ${String(e)}`);
    }
  };

  /** Watch what `at` has now, then scan it: what comes after a folder was
   *  scanned is heard of by its watch. */
  const run = async (at: ScanDir): Promise<void> => {
    if (at.running) {
      at.again = true;
      return;
    }
    at.running = true;
    if (at.polling === null) {
      const synced = syncFolders(at).then(() => true);
      if ((await answerBy(Date.now() + LOOK_WITHIN_MS, synced)) === null) {
        poll(at, "it did not answer in time");
      }
    }
    if (at.gone) return;
    await answerBy(Date.now() + RESCAN_WITHIN_MS, scan(at));
    at.running = false;
    if (!at.again || at.gone) return;
    at.again = false;
    void run(at);
  };

  const forget = (at: ScanDir) => {
    at.gone = true;
    closeAll(at);
    if (at.waiting !== null) clearTimeout(at.waiting);
    if (at.polling !== null) clearInterval(at.polling);
    scanDirs.delete(at.dir);
  };

  const watch = (dirs: readonly string[]) => {
    if (disposed) return;
    for (const at of scanDirs.values()) if (!dirs.includes(at.dir)) forget(at);
    for (const dir of dirs) {
      if (scanDirs.has(dir)) continue;
      const at: ScanDir = {
        dir,
        folders: new Map(),
        waiting: null,
        polling: null,
        running: false,
        again: false,
        gone: false
      };
      scanDirs.set(dir, at);
      void run(at);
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
