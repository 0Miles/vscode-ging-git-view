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
import { folderIdentity } from "@ging/core/backend/utils/repoSearch";
import type { HostLogger } from "@ging/core/host/ports";

import type { FolderRead, FoldersIn, FoldersRead } from "./scanDirectories";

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
  /** Any scan of `dir` ended, a Home page's too, and found `scan`: the folders
   *  it read are watched from then on, and no others, whatever was before. A
   *  watch may not be told that its folder is another one now, or gone. */
  saw(dir: string, scan: Scan): void;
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
 *  path as it spells them, each with which one it was and the folders in it. */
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

/** A folder a watch is open on. */
type WatchedFolder = {
  watcher: { close(): void };
  /** The folder it was when that began. */
  was: string;
  /** The folders in it, as read once the watch was open and as heard of
   *  since: never read anew, or one that came meanwhile would be taken for
   *  known before its event is. One only a scan has told of is not put here
   *  either (`compare`), for the same reason. */
  inside: Promise<Map<string, string>>;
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
  unwatched: ReadonlyMap<string, FoldersIn>;
  /** What the scan applied last read: what it found is on the list. */
  read: FoldersRead;
  /** The rescan waiting for `RESCAN_AFTER_MS` to pass. */
  waiting: NodeJS.Timeout | null;
  /** Rescans it every `POLL_EVERY_MS`, while it is not watched. */
  polling: NodeJS.Timeout | null;
  /** Why it is was said in the log. */
  logged: boolean;
  /** A look at its folders has not ended in time yet. Till it does there is
   *  none at any, and only polling tells what comes to them. */
  late: boolean;
  /** The platform does not watch it, and is not asked again. */
  unwatchable: boolean;
  /** A rescan is under way; and another was asked for meanwhile. */
  running: boolean;
  again: boolean;
  /** What the last scan that ended meanwhile found, its own among them. */
  saw: Scan | null;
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

/** `name` in `folder`, spelled as the scan does: `path.posix.join` would make
 *  another place of `//server/share`, a network share on Windows. */
const inFolder = (folder: string, name: string): string => `${folder}/${name}`;

/** Whether `one` and `other` may be two spellings of one name: they are alike
 *  but for letter case and how an accent is composed. An event has the
 *  spelling whoever made or deleted the folder used; a scan, the disk's own.
 *  Only a disk can say whether they are one, for on another both may be there. */
const alike = (one: string, other: string): boolean => {
  const [a, b] = [one, other].map((name) => name.normalize("NFC").toUpperCase());
  return a === b;
};

/** The names in `folder`, as the disk spells them. */
const namesIn = (folder: string): Promise<string[]> => fs.promises.readdir(folder).catch(() => []);

/** The folders directly in `folder`, by name, and its `.git`; none when it
 *  cannot be read. One look at a time: one on a disk that does not answer
 *  holds one of the few threads every read of the disk shares, for good. */
async function foldersIn(folder: string): Promise<Map<string, string>> {
  const entries = await fs.promises.readdir(folder, { withFileTypes: true }).catch(() => []);
  const found = await evalPromises(
    entries.filter((entry) => !entry.isFile() || entry.name === ".git"),
    1,
    async ({ name }) => [name, await folderIdentity(inFolder(folder, name))] as const
  );
  return new Map(found.flatMap(([name, was]) => (was === null ? [] : [[name, was] as const])));
}

/** Whether the folders `inside` one are those a scan `saw` in it, and none
 *  another of the same name. No clock is asked: a disk's own may not be the
 *  app's. */
const asSeen = (inside: FoldersIn, saw: FoldersIn): boolean =>
  inside.size === saw.size && [...saw].every(([name, was]) => inside.get(name) === was);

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

  /** Rescan `at` every five minutes instead of watching it, till a scan reads
   *  it: `why`, for the log, unless it is only a repository now. */
  const poll = (at: ScanDir, why: string | null) => {
    if (at.gone || at.unwatchable) return;
    if (why !== null && !at.logged) {
      logger.log(
        `scan directories: cannot watch ${at.dir}, rescanning it every ` +
          `${POLL_EVERY_MS / 60_000} minutes instead: ${why}`
      );
    }
    at.logged = why !== null;
    closeAll(at);
    at.polling ??= setInterval(() => void run(at, rescan), POLL_EVERY_MS);
  };

  /** The platform does not watch `at`, or not in time: polled for as long as
   *  the app runs, for it would most likely fail again each time. */
  const giveUp = (at: ScanDir, why: string) => {
    poll(at, why);
    at.unwatchable = true;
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
      at.late = true;
      poll(at, "it did not answer in time");
      // No other is begun beside it.
      await looks;
      at.late = false;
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
    const now = await folderIdentity(folder);
    watched.looking = false;
    if (at.folders.get(folder) !== watched) return;
    if (now === watched.was) {
      if (watched.error !== undefined) giveUp(at, `${folder}: ${String(watched.error)}`);
      return;
    }
    if (folder === at.dir && now === null) poll(at, "the folder is not there");
    else close(at, folder);
    rescanLater(at);
  };

  /** What the watch on `folder` told: to be rescanned for when it is news to
   *  the watch, or not what the list has, as the last scan saw it. */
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
      if (alike(name, path.posix.basename(folder))) await lookAgain(at, folder);
      return;
    }
    const inside = await watched.inside;
    const saw = at.read.get(folder)?.inside ?? new Map<string, string>();
    const known = [...inside.keys(), ...saw.keys()].filter((one) => alike(one, name));
    let spelled = [name];
    if (!known.includes(name) && (await folderIdentity(inFolder(folder, name))) !== null) {
      spelled = (await namesIn(folder)).filter((one) => alike(one, name));
      // By no name the disk gives: a short one of Windows', say.
      if (spelled.length === 0) rescanLater(at);
    }
    // Each folder that may be meant, by its own name.
    await evalPromises([...new Set([...known, ...spelled])], 1, async (one) => {
      const now = await folderIdentity(inFolder(folder, one));
      if (at.folders.get(folder) !== watched) return;
      const listed = at.read.get(folder)?.inside.get(one) ?? null;
      // A file, or a folder that is still the one it was.
      if (now === (inside.get(one) ?? null) && now === listed) {
        if (now === null) await lookAgain(at, folder);
        return;
      }
      if (now === null) inside.delete(one);
      else inside.set(one, now);
      rescanLater(at);
    });
  };

  /** Hold what is known to be in `folder`, which is `watched`, against what a
   *  scan `saw` in it: either may be the older one, for an event may have been
   *  heard while the scan went on, or never. What they differ in is looked at,
   *  nothing else, and rescanned for when it is not as the scan saw it. */
  const compare = async (at: ScanDir, folder: string, watched: WatchedFolder, saw: FoldersIn) => {
    const inside = await watched.inside;
    const differ = [...new Set([...inside.keys(), ...saw.keys()])].filter(
      (name) => inside.get(name) !== saw.get(name)
    );
    // One at a time, as `foldersIn`.
    await evalPromises(differ, 1, async (name) => {
      const known = inside.get(name);
      const seen = saw.get(name);
      let now = await folderIdentity(inFolder(folder, name));
      // One renamed by letter case alone is still there by its old name, on a
      // disk that takes the one for the other.
      if (now !== null && seen === undefined && !(await namesIn(folder)).includes(name)) now = null;
      // Closed, or told of it meanwhile.
      if (at.folders.get(folder) !== watched || inside.get(name) !== known) return;
      const asSaw = now === (seen ?? null);
      // There, as the scan saw it: its event may be yet to come.
      if (asSaw && now !== null) return;
      // As the scan has it from now on, so that one the scans never see is
      // rescanned for once.
      if (seen === undefined) inside.delete(name);
      else inside.set(name, seen);
      if (!asSaw) rescanLater(at);
    });
  };

  /** Watch `folder`, as a scan `read` it, if no watch is open on that one:
   *  what came or went in it before one was is rescanned for. */
  const watchOne = async (at: ScanDir, folder: string, read: FolderRead): Promise<void> => {
    if (at.gone || at.unwatchable) return;
    const open = at.folders.get(folder);
    if (open?.was === read.was) {
      await compare(at, folder, open, read.inside);
      return;
    }
    const was = await folderIdentity(folder);
    if (at.gone || at.unwatchable) return;
    // Deleted and made anew: the watch open is on the one deleted.
    if (at.folders.get(folder)?.was !== was) close(at, folder);
    if (at.folders.has(folder)) return;
    if (was === null) {
      if (folder === at.dir) poll(at, "the folder is not there");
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
      if ((await folderIdentity(folder)) === was) giveUp(at, `${folder}: ${String(e)}`);
      else rescanLater(at);
      return;
    }
    const inside = foldersIn(folder);
    at.folders.set(folder, { watcher, was, inside, looking: false });
    if (!asSeen(await inside, read.inside)) rescanLater(at);
  };

  /** Watch the folders in `at` that the scan read, and no longer others: one
   *  watched already is not read anew. Nothing in a repository is: a scan
   *  directory that is one itself is polled, till it is one no more. */
  const sync = async (at: ScanDir, { repos, read }: Scan): Promise<void> => {
    if (at.gone || at.unwatchable || at.late) return;
    if (repos.includes(at.dir)) {
      poll(at, null);
      return;
    }
    if (!read.has(at.dir)) {
      poll(at, "it cannot be read");
      return;
    }
    if (at.polling !== null) clearInterval(at.polling);
    at.polling = null;
    if (at.logged) logger.log(`scan directories: watching ${at.dir} again`);
    at.logged = false;
    for (const folder of at.folders.keys()) if (!read.has(folder)) close(at, folder);
    const toWatch = ([folder]: [string, unknown]) => !rootOnly || folder === at.dir;
    const unwatched = [...read].filter((one) => !toWatch(one));
    at.unwatched = new Map(unwatched.map(([folder, { inside }]) => [folder, inside]));
    lookLater();
    // One at a time, as `foldersIn`.
    await evalPromises([...read].filter(toWatch), 1, ([folder, one]) => watchOne(at, folder, one));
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
      if (found === null) poll(at, "it did not answer in time");
      else {
        at.read = found.read;
        const synced = sync(at, found).then(() => true);
        if ((await answerBy(Date.now() + WATCH_WITHIN_MS, synced)) === null) {
          at.stuck = true;
          void synced.then(() => (at.stuck = false));
          giveUp(at, "it did not answer in time");
        }
      }
    } catch (e) {
      poll(at, String(e));
    }
    at.running = false;
    const { again, saw: seen } = at;
    at.again = false;
    at.saw = null;
    if (again) void run(at, rescan);
    else if (seen !== null) void run(at, async () => seen);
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
        read: new Map(),
        waiting: null,
        polling: null,
        logged: false,
        late: false,
        unwatchable: false,
        running: false,
        again: false,
        saw: null,
        stuck: false,
        gone: false
      };
      scanDirs.set(dir, at);
      void run(at, scanned);
    }
  };

  return {
    watch,
    saw: (dir, scan) => {
      const at = scanDirs.get(dir);
      if (at === undefined) return;
      if (at.running) at.saw = scan;
      else void run(at, async () => scan);
    },
    dispose: () => {
      watch([]);
      disposed = true;
    }
  };
}
