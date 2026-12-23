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

/** How often a scan directory that is not watched is rescanned. */
export const POLL_EVERY_MS = 5 * 60_000;

/** How long a scan, and then opening the watches, may take before the
 *  directory counts as one that does not answer: it may never. */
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

export type ScanDirWatchDeps = {
  /** How many folders below a scan directory a scan looks into. */
  depth: number;
  /** The repositories in `dir`, by the scan under way or done already, or by
   *  one now. It may never answer. */
  scanned: (dir: string) => Promise<readonly string[]>;
  /** Scan `dir` again, and keep what it finds for the Home pages: the
   *  repositories found. Asked while a scan of it is under way, it starts none
   *  beside that one; it may never answer. */
  rescan: (dir: string) => Promise<readonly string[]>;
  logger: Pick<HostLogger, "log">;
  watchFolder?: WatchFolder;
  /** Whether the scan directory alone is watched, and the folders in it are
   *  heard of through it. On Windows a folder cannot be renamed while
   *  anything has a folder in it open, as a watch does: one on each would
   *  keep the user from renaming their directory. There a folder something
   *  came or went in is told, as changed, by the watch on the one it is in. */
  rootOnly?: boolean;
};

/** Which folder a path names — one deleted and made anew is another, though
 *  at the same path — or null when it names none. */
type FolderIdentity = string | null;

/** A folder heard of: its watch, null when it is heard of through the one it
 *  is in; the folder it was when that began; and the folders in it as last
 *  seen. */
type HeardFolder = {
  watcher: { close(): void } | null;
  was: FolderIdentity;
  inside: Map<string, FolderIdentity>;
  /** Whether it is still there is being looked at. */
  looking: boolean;
};

/** A scan directory. */
type ScanDir = {
  dir: string;
  /** By path: itself, and the folders below it a scan reads. */
  folders: Map<string, HeardFolder>;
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

/** The folder at `at`, through a link as the scan reads it, and when anything
 *  last came or went in it (epoch ms); null when there is none. */
async function lookAt(at: string): Promise<{ identity: string; changedAt: number } | null> {
  const stat = await fs.promises.stat(at, { bigint: true }).catch(() => null);
  if (stat === null || !stat.isDirectory()) return null;
  return {
    identity: `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`,
    changedAt: Number(stat.mtimeMs)
  };
}

async function identityOf(at: string): Promise<FolderIdentity> {
  return (await lookAt(at))?.identity ?? null;
}

/** The folders directly in `folder`, by name; none when it cannot be read.
 *  One look at a time: one on a disk that does not answer holds one of the
 *  few threads every read of the disk shares, for good. */
async function foldersIn(folder: string): Promise<Map<string, FolderIdentity>> {
  const names = await fs.promises.readdir(folder).catch(() => []);
  const found = await evalPromises(
    names.filter((name) => name !== ".git"),
    1,
    async (name) => [name, await identityOf(path.posix.join(folder, name))] as const
  );
  return new Map(found.filter(([, identity]) => identity !== null));
}

const sameFolders = (a: Map<string, FolderIdentity>, b: Map<string, FolderIdentity>): boolean =>
  a.size === b.size && [...a].every(([name, identity]) => b.get(name) === identity);

/** Hear of `folder` no more. */
function close(at: ScanDir, folder: string): void {
  at.folders.get(folder)?.watcher?.close();
  at.folders.delete(folder);
}

function closeAll(at: ScanDir): void {
  for (const folder of at.folders.keys()) close(at, folder);
}

export function createScanDirWatch({
  depth,
  scanned,
  rescan,
  logger,
  watchFolder = watchFolderOnDisk,
  rootOnly = process.platform === "win32"
}: ScanDirWatchDeps): ScanDirWatch {
  const scanDirs = new Map<string, ScanDir>();
  let disposed = false;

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

  /** `folder` may be there no more, or be another one: then what is heard is
   *  of the one that went. Nothing but its own watch tells of the scan
   *  directory itself. One look at a time: on Windows a folder deleted tells
   *  its watch so without end (#515). */
  const lookAgain = async (at: ScanDir, folder: string, error?: unknown) => {
    const heard = at.folders.get(folder);
    if (heard === undefined || heard.looking) return;
    heard.looking = true;
    const now = await identityOf(folder);
    heard.looking = false;
    if (at.folders.get(folder) !== heard) return;
    if (now === heard.was) {
      if (error !== undefined) giveUp(at, `${folder}: ${String(error)}`);
      return;
    }
    if (folder === at.dir && now === null) giveUp(at, "the folder is not there");
    else close(at, folder);
    rescanLater(at);
  };

  /** Something may have come or gone in `folder`, no one says what. */
  const readAgain = async (at: ScanDir, folder: string) => {
    const heard = at.folders.get(folder);
    if (heard === undefined) return;
    const inside = await foldersIn(folder);
    if (at.folders.get(folder) !== heard || sameFolders(heard.inside, inside)) return;
    heard.inside = inside;
    rescanLater(at);
  };

  /** What the watch on `folder` told. */
  const told = async (at: ScanDir, folder: string, name: string | null, changed: boolean) => {
    const heard = at.folders.get(folder);
    if (heard === undefined) return;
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
    const entry = path.posix.join(folder, name);
    if (changed) {
      if (at.folders.has(entry)) await readAgain(at, entry);
      else if (name === path.posix.basename(folder)) await lookAgain(at, folder);
      return;
    }
    const now = await identityOf(entry);
    if (at.folders.get(folder) !== heard) return;
    // A file, or a folder that is still the one it was.
    if (now === (heard.inside.get(name) ?? null)) {
      if (now === null) await lookAgain(at, folder);
      return;
    }
    if (now === null) heard.inside.delete(name);
    else heard.inside.set(name, now);
    rescanLater(at);
  };

  /** Hear of `folder` — the one `was` names — and of the folders below it, down
   *  to `levels` in all, that the scan which began at `began` read: not of the
   *  `repos` it found. What came or went in one between that scan and its
   *  watch, the folder's own time tells. `reached` is told each one. */
  const hearFrom = async (
    at: ScanDir,
    folder: string,
    was: FolderIdentity,
    levels: number,
    scan: { repos: readonly string[]; began: number; reached: Set<string> }
  ): Promise<void> => {
    if (at.gone || at.unwatchable) return;
    scan.reached.add(folder);
    // Deleted and made anew: the watch open is on the one deleted.
    if (at.folders.get(folder)?.was !== was) close(at, folder);
    let heard = at.folders.get(folder);
    const fresh = heard === undefined;
    if (heard === undefined) {
      let watcher: HeardFolder["watcher"] = null;
      try {
        if (folder === at.dir || !rootOnly) {
          watcher = watchFolder(
            folder,
            (name, changed) => void told(at, folder, name, changed),
            (error) => void lookAgain(at, folder, error)
          );
        }
      } catch (e) {
        if ((await identityOf(folder)) === was) giveUp(at, `${folder}: ${String(e)}`);
        else rescanLater(at);
        return;
      }
      heard = { watcher, was, inside: new Map(), looking: false };
      at.folders.set(folder, heard);
    }
    heard.inside = await foldersIn(folder);
    if (fresh && ((await lookAt(folder))?.changedAt ?? Infinity) > scan.began) rescanLater(at);
    if (levels <= 1) return;
    // One at a time, as `foldersIn`.
    await evalPromises([...heard.inside], 1, async ([name, identity]) => {
      const below = path.posix.join(folder, name);
      if (!scan.repos.includes(below)) await hearFrom(at, below, identity, levels - 1, scan);
    });
  };

  /** Hear of the folders in `at` that the scan read, and no longer of others.
   *  Nothing in a repository is: a scan directory that is one itself is
   *  polled, till it is one no more. */
  const sync = async (at: ScanDir, repos: readonly string[], began: number): Promise<void> => {
    if (at.gone || at.unwatchable) return;
    if (repos.includes(at.dir)) {
      poll(at);
      return;
    }
    if (at.polling !== null) clearInterval(at.polling);
    at.polling = null;
    const identity = await identityOf(at.dir);
    if (identity === null) {
      giveUp(at, "the folder is not there");
      return;
    }
    const reached = new Set<string>();
    await hearFrom(at, at.dir, identity, Math.max(1, depth), { repos, began, reached });
    for (const folder of at.folders.keys()) if (!reached.has(folder)) close(at, folder);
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
    const began = Date.now();
    try {
      const repos = await answerBy(began + SCAN_WITHIN_MS, scan(at.dir));
      if (repos === null) giveUp(at, "it did not answer in time");
      else {
        const synced = sync(at, repos, began).then(() => true);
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
