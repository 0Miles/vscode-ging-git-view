/* The desktop `Watcher` (`@ging/core/host/ports`): the current repository's
 * folder watched with Node's own recursive `fs.watch`, filtered and debounced
 * as the VS Code host's RepoFileWatcher does — and, for a linked worktree or
 * a submodule, the git dirs it keeps outside that folder (#514); and the one
 * non-recursive watch the Stash side view needs of it (`watchOneOnDisk`). */

import * as fs from "node:fs";
import * as path from "node:path";

import type { WatchPath } from "@ging/core/backend/queries/gitDirs";
import {
  isWatchedRepoPath,
  REPO_CHANGE_DEBOUNCE_MS,
  REPO_RESUME_GRACE_MS
} from "@ging/core/backend/utils/repoWatchPaths";
import type { WatchOne } from "@ging/core/extension/stashWatch";
import type { Watcher } from "@ging/core/host/ports";

export type DesktopWatcherOptions = {
  /** How long the watched files must stay quiet before the graph refreshes. */
  debounceMs?: number;
  /** How long after `unmute` changes are still ignored; see
   *  `REPO_RESUME_GRACE_MS`. */
  resumeGraceMs?: number;
  /** Told when a repository cannot be watched, or stops being watchable. */
  onError?: (message: string) => void;
  /** What of `repo`'s git dirs lies outside its folder, watched too (#514):
   *  a linked worktree's HEAD and reflog, the branches it shares, the other
   *  worktrees (core's `findWatchPathsOutside`). Left out, the folder alone
   *  is watched. */
  outside?: (repo: string) => PromiseLike<WatchPath[]>;
  /** Where a folder is looked at, `fs.promises` unless a test hands it one
   *  that never answers (#621). */
  disk?: WatcherDisk;
};

/** The one look at the disk the watcher takes itself: which folder a path
 *  names now. */
export type WatcherDisk = {
  stat(
    folder: string,
    options: { bigint: true }
  ): Promise<{ dev: bigint; ino: bigint; birthtimeNs: bigint }>;
};

/** How long a look at a folder may take before the watcher gives up on it
 *  (#621): a hard-mounted share gone away never answers. Watching it waits on
 *  that look, and `isWatching` answers no without it. As long as
 *  `repoPresence` waits on git. */
const LOOK_WITHIN_MS = 15_000;

export type DesktopWatcher = Watcher & {
  /** Watch nothing, and drop a refresh still waiting out the debounce. */
  stop(): void;
};

/**
 * Core's `WatchOne`, on disk: the name `target.glob` directly inside
 * `target.base`, watched without recursion — what the Stash side view's watch
 * hangs on (`createStashViewWatch`, #400). An event that names no file is
 * taken as one for it: Node leaves the name out where the platform does not
 * say. A folder that cannot be watched, or stops being watchable, is told to
 * `onError` and watched no longer.
 */
export function watchOneOnDisk(onError: (message: string) => void): WatchOne {
  return ({ base, glob }, onEvent) => {
    try {
      const watcher = fs.watch(base, (_event, file) => {
        if (file === null || file === glob) onEvent();
      });
      watcher.on("error", (e) => {
        onError(`Stopped watching ${glob} in ${base}: ${String(e)}`);
        watcher.close();
      });
      return { dispose: () => watcher.close() };
    } catch (e) {
      onError(`Cannot watch ${glob} in ${base}: ${String(e)}`);
      return { dispose: () => {} };
    }
  };
}

/** Which folder a path names — a folder gone and come back is another one,
 *  though at the same path — or null when it names none. The time it was
 *  made as well as its inode: a file system may give a new folder the inode
 *  of one just deleted. */
type FolderIdentity = string | null;

/** A look that did not answer within `LOOK_WITHIN_MS`. */
const LATE = Symbol("late");

/** What `look` finds, or `LATE` once `LOOK_WITHIN_MS` has gone by first. */
function inTime<T>(look: Promise<T>): Promise<T | typeof LATE> {
  let late: NodeJS.Timeout | undefined;
  const timeUp = new Promise<typeof LATE>((resolve) => {
    late = setTimeout(() => resolve(LATE), LOOK_WITHIN_MS);
    late.unref?.();
  });
  return Promise.race([look, timeUp]).finally(() => clearTimeout(late));
}

/** Whether `file`, relative to a `WatchPath`'s base in the platform's
 *  spelling, is one its `glob` names: `**` anything, otherwise name by name,
 *  `*` standing for any one name. */
function inGlob(glob: string, file: string): boolean {
  if (glob === "**") return true;
  const want = glob.split("/");
  const got = file.split(/[\\/]/);
  return want.length === got.length && want.every((name, i) => name === "*" || name === got[i]);
}

/**
 * The looks at which folder a path names now, taken on `disk` off the main
 * thread (ADR-0027's #394 addendum): a network share that does not answer
 * would freeze every window. Never two at once for one path (#621): a stat
 * on a share that never answers holds one of libuv's four threads for good,
 * and every reload of the graph, every event, would take another, till the
 * main process's other file and DNS work waited behind them.
 */
function folderLooks(disk: WatcherDisk) {
  /** The look under way at each path. */
  const under = new Map<string, Promise<FolderIdentity>>();
  /** The look each path waits to begin once the one under way has answered. */
  const queued = new Map<string, Promise<FolderIdentity>>();
  const begin = (folder: string) => {
    const look = disk.stat(folder, { bigint: true }).then(
      (stat): FolderIdentity => `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`,
      () => null
    );
    under.set(folder, look);
    void look.then(() => {
      if (under.get(folder) === look) under.delete(folder);
    });
    return look;
  };
  return {
    /** What the look under way at `folder` finds, or a new one. */
    any: (folder: string) => under.get(folder) ?? begin(folder),
    /** What a look begun no earlier than now finds: one under way may have
     *  begun before the folder now there, or before what was just heard of
     *  it, so it is waited out, and then one begun after it. */
    fresh: (folder: string): Promise<FolderIdentity> => {
      const old = under.get(folder);
      if (old === undefined) return begin(folder);
      let next = queued.get(folder);
      if (next === undefined) {
        next = old.then(() => {
          queued.delete(folder);
          return under.get(folder) ?? begin(folder);
        });
        queued.set(folder, next);
      }
      return next;
    }
  };
}

type FolderLooks = ReturnType<typeof folderLooks>;

/** A watched folder's guard: asked after each event on its watch whether the
 *  folder is still the one watched, one look at a time. */
type FolderGuard = {
  /** The folder the path named when it was first watched. */
  was: FolderIdentity;
  /** An event was heard: look, or — a look under way — look again after it,
   *  for the event may have come of the folder going after that look began. */
  heard(): void;
  /** Look no more. */
  end(): void;
};

/**
 * Guard `folder`, `was` when it was first watched: `gone` is called once,
 * after an event, when the path names no folder, or another folder than the
 * one watched. A recursive watch on a folder deleted under it is neither
 * closed nor told an error: on Windows it sends rename events, named by the
 * folder itself, without end (#515); on Linux the folder's own event may come
 * while a look begun for an earlier one is still under way, which is why that
 * look is followed by another. Its looks are `looks`', shared with whatever
 * else looks at the folder: a look that never answers is waited on, not
 * taken again.
 */
function folderGuard(
  folder: string,
  was: FolderIdentity,
  looks: FolderLooks,
  gone: () => void
): FolderGuard {
  let looking = false;
  let again = false;
  let ended = false;
  const look = () => {
    looking = true;
    void looks.fresh(folder).then((now) => {
      looking = false;
      const heardSince = again;
      again = false;
      if (ended) return;
      // Not there, or another folder there: one never told apart at the
      // start is not taken for gone while a folder is there.
      if (now === null || (was !== null && now !== was)) {
        ended = true;
        gone();
      } else if (heardSince) look();
    });
  };
  return {
    was,
    heard: () => {
      if (ended) return;
      if (looking) again = true;
      else look();
    },
    end: () => {
      ended = true;
    }
  };
}

/** `onRepoChange` is the graph refresh: called once the watched repository
 *  has changed and gone quiet again, never for a change made while muted —
 *  and once more when its folder went away, the watch stopped (#515), so the
 *  Tab looks again and finds it gone (#454). */
export function createDesktopWatcher(
  onRepoChange: () => void,
  {
    debounceMs = REPO_CHANGE_DEBOUNCE_MS,
    resumeGraceMs = REPO_RESUME_GRACE_MS,
    onError = () => {},
    outside,
    disk = fs.promises
  }: DesktopWatcherOptions = {}
): DesktopWatcher {
  /** Every look at a folder, the guards' and `isWatching`'s: one at a time
   *  for each folder (#621). */
  const looks = folderLooks(disk);
  /** What is watched: the path, the recursive watch on it and its guard;
   *  and the watches of its git dirs outside it (#514), each with its own. */
  let watched: {
    repo: string;
    root: fs.FSWatcher;
    guard: FolderGuard;
    outside: { watcher: fs.FSWatcher; guard: FolderGuard }[];
  } | null = null;
  /** The path `start` was asked to watch, while it waits for its folder to
   *  be looked at before watching it (#621): `done` once it watches it, or
   *  has given up. */
  let starting: { repo: string; done: Promise<void> } | null = null;
  let pending: NodeJS.Timeout | null = null;
  /** Changes are ignored until then: forever while muted, and for the grace
   *  after `unmute`. */
  let resumeAt = 0;

  const cancelPending = () => {
    if (pending !== null) clearTimeout(pending);
    pending = null;
  };

  const stop = () => {
    starting = null;
    watched?.root.close();
    watched?.guard.end();
    watched?.outside.forEach(({ watcher, guard }) => {
      watcher.close();
      guard.end();
    });
    watched = null;
    cancelPending();
  };

  /** A change to something watched. */
  const changed = () => {
    if (Date.now() < resumeAt) return;
    cancelPending();
    pending = setTimeout(() => {
      pending = null;
      onRepoChange();
    }, debounceMs);
  };

  /** The Tab's folder gone (#515): every watch stopped, said once, and the
   *  graph told once — unless muted — so the Tab looks again and finds it
   *  gone (#454). A folder there again at the path is another one, as
   *  `isWatching` takes it, which `selectRepo` watches anew (#523). */
  const folderGone = (at: NonNullable<typeof watched>) => {
    if (watched !== at) return;
    stop();
    onError(`Stopped watching ${at.repo}: the folder is not there any more`);
    if (Date.now() >= resumeAt) onRepoChange();
  };

  /** A folder outside the Tab's gone, its watch closed: said once — unless
   *  the Tab's own folder went in the same deletion (a linked worktree kept
   *  inside its main clone, deleted whole), which the Tab's one line says
   *  (#515). Looked at once the deletion has had a debounce to finish: it may
   *  reach the Tab's folder only after this one. */
  const outsideGone = (at: NonNullable<typeof watched>, base: string) => {
    setTimeout(() => {
      const was = at.guard.was;
      void looks.fresh(at.repo).then((now) => {
        // Stopped since: by the Tab's own line, or by GING.
        if (watched !== at) return;
        if (now === null || (was !== null && now !== was)) folderGone(at);
        else onError(`Stopped watching ${base}: the folder is not there any more`);
      });
    }, debounceMs).unref();
  };

  /** Watch `paths`, outside `at.repo`'s folder, for as long as `at` is
   *  watched. A file is watched through its folder, without recursion; the
   *  branches (`**`), and each worktree's HEAD in `worktrees` (#625), with
   *  it, narrowed to what the globs name. One watch, and one guard, for each
   *  folder, whatever number of globs is watched in it: two would say twice
   *  that it went (#625 review F3). A folder that is not there — a reflog not
   *  kept, a submodule with no worktrees — is not watched, and not said. One
   *  that goes away — the main clone deleted under a linked worktree — has
   *  its watch closed and is said once (`outsideGone`), as the Tab's own
   *  folder is: a recursive watch left on it floods as the folder's would
   *  (#515). Each folder is watched once a look at it has answered in time,
   *  as the Tab's own is (`start`, #621). */
  const watchOutside = (at: NonNullable<typeof watched>, paths: WatchPath[]) => {
    const globsIn = new Map<string, string[]>();
    for (const { base, glob } of paths) globsIn.set(base, [...(globsIn.get(base) ?? []), glob]);
    for (const [base, globs] of globsIn) {
      const named = globs.length === 1 ? path.join(base, globs[0]) : base;
      void inTime(looks.fresh(base)).then((was) => {
        if (watched !== at) return;
        if (was === LATE) {
          onError(`Cannot watch ${named}: its folder did not answer in time`);
        } else watchOutsideFolder(at, base, globs, named, was);
      });
    }
  };

  /** Watch `globs` in `base`, outside `at.repo`'s folder (`watchOutside`),
   *  told as `named`, the folder there `was` when looked at. */
  const watchOutsideFolder = (
    at: NonNullable<typeof watched>,
    base: string,
    globs: string[],
    named: string,
    was: FolderIdentity
  ) => {
    // A glob reaching into the folders in `base` (`*/HEAD`) needs a
    // recursive watch too, narrowed to what it names.
    const recursive = globs.some((glob) => glob === "**" || glob.includes("/"));
    let entry: { watcher: fs.FSWatcher; guard: FolderGuard } | undefined;
    const close = () => {
      if (entry === undefined) return;
      entry.watcher.close();
      entry.guard.end();
      at.outside = at.outside.filter((e) => e !== entry);
    };
    try {
      const watcher = fs.watch(base, { recursive }, (_event, file) => {
        if (entry === undefined || !at.outside.includes(entry)) return;
        entry.guard.heard();
        if (file === null || globs.some((glob) => inGlob(glob, file))) changed();
      });
      watcher.on("error", (e) => {
        onError(`Stopped watching ${named}: ${String(e)}`);
        close();
      });
      entry = {
        watcher,
        guard: folderGuard(base, was, looks, () => {
          close();
          outsideGone(at, base);
        })
      };
      at.outside.push(entry);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
        onError(`Cannot watch ${named}: ${String(e)}`);
      }
    }
  };

  /** Watch `repo`, its folder there `was` when looked at. */
  const watchRepo = (repo: string, was: FolderIdentity) => {
    let at: NonNullable<typeof watched> | undefined;
    try {
      /** `file` is relative to the repository, in the platform's
       *  spelling; Node leaves it out when the platform does not say. */
      const root = fs.watch(repo, { recursive: true }, (_event, file) => {
        if (at === undefined || watched !== at) return;
        at.guard.heard();
        if (file !== null && !isWatchedRepoPath(file.replace(/\\/g, "/"))) return;
        changed();
      });
      root.on("error", (e) => {
        onError(`Stopped watching ${repo}: ${String(e)}`);
        if (watched?.root === root) stop();
      });
      const self: NonNullable<typeof watched> = {
        repo,
        root,
        guard: folderGuard(repo, was, looks, () => folderGone(self)),
        outside: []
      };
      at = self;
      watched = self;
    } catch (e) {
      onError(`Cannot watch ${repo}: ${String(e)}`);
      return;
    }
    if (outside === undefined) return;
    const started = at;
    void Promise.resolve(outside(repo)).then(
      (paths) => {
        // Stopped, or started on another worktree, since it was asked.
        if (watched === started) watchOutside(started, paths);
      },
      (e: unknown) => onError(`Cannot find the git dirs of ${repo}: ${String(e)}`)
    );
  };

  return {
    // Watched only once a look at its folder has answered in time (#621):
    // `fs.watch` finds the folder on the main thread itself, and on a share
    // that does not answer would freeze every window. A look of its own: one
    // already under way may have begun before the folder now there.
    start(repo) {
      stop();
      // Settles once it watches `repo`, or has given up on it: the graph's
      // reload waits on it to watch again (#523).
      const self: NonNullable<typeof starting> = {
        repo,
        done: inTime(looks.fresh(repo)).then((was) => {
          if (starting !== self) return;
          starting = null;
          if (was === LATE) onError(`Cannot watch ${repo}: its folder did not answer in time`);
          else watchRepo(repo, was);
        })
      };
      starting = self;
      return self.done;
    },
    // A watch on a folder that went away watches what is gone, though its path
    // names a folder again (#523): a disk mounted again, a clone made anew.
    // Not watching, too, when the folder does not answer in time (#621).
    async isWatching(repo) {
      const start = starting;
      if (start?.repo === repo) await start.done;
      const at = watched;
      if (at === null || at.repo !== repo) return false;
      const now = await inTime(looks.any(repo));
      return watched === at && at.guard.was !== null && now === at.guard.was;
    },
    mute() {
      resumeAt = Infinity;
      // A refresh still waiting would land in the middle of GING's own
      // command; the refresh that follows the command covers its change too.
      cancelPending();
    },
    unmute() {
      resumeAt = Date.now() + resumeGraceMs;
    },
    stop
  };
}
