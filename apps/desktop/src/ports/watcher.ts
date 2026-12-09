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
};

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

/** Which folder a path names now — a folder gone and come back is another
 *  one, though at the same path — or null when it names none. The time it was
 *  made as well as its inode: a file system may give a new folder the inode
 *  of one just deleted. Looked at off the main thread (ADR-0027's #394
 *  addendum): a network share that does not answer would freeze every
 *  window. */
function folderIdentity(repo: string): Promise<string | null> {
  return fs.promises.stat(repo, { bigint: true }).then(
    (stat) => `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`,
    () => null
  );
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

/** A watched folder's guard: asked after each event on its watch whether the
 *  folder is still the one watched, one look at a time. */
type FolderGuard = {
  /** The folder the path named when it was first watched. */
  folder: Promise<string | null>;
  /** An event was heard: look, or — a look under way — look again after it,
   *  for the event may have come of the folder going after that look began. */
  heard(): void;
  /** Look no more. */
  end(): void;
};

/**
 * Guard `folder`: `gone` is called once, after an event, when the path names
 * no folder, or another folder than the one watched. A recursive watch on a
 * folder deleted under it is neither closed nor told an error: on Windows it
 * sends rename events, named by the folder itself, without end (#515); on
 * Linux the folder's own event may come while a look begun for an earlier one
 * is still under way, which is why that look is followed by another.
 */
function folderGuard(folder: string, gone: () => void): FolderGuard {
  // A look of its own: one already under way may have begun before the
  // folder now there.
  const then = folderIdentity(folder);
  let looking = false;
  let again = false;
  let ended = false;
  const look = () => {
    looking = true;
    void Promise.all([then, folderIdentity(folder)]).then(([was, now]) => {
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
    folder: then,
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
    outside
  }: DesktopWatcherOptions = {}
): DesktopWatcher {
  /** What is watched: the path, the recursive watch on it and its guard;
   *  and the watches of its git dirs outside it (#514), each with its own. */
  let watched: {
    repo: string;
    root: fs.FSWatcher;
    guard: FolderGuard;
    outside: { watcher: fs.FSWatcher; guard: FolderGuard }[];
  } | null = null;
  /** The look at which folder a path names now, while one is under way:
   *  every `isWatching` meanwhile shares it, so a share that does not answer
   *  holds one look, not one for each reload of the graph. */
  let looking: { repo: string; folder: Promise<string | null> } | null = null;
  const lookAt = (repo: string) => {
    if (looking?.repo === repo) return looking.folder;
    const look = { repo, folder: folderIdentity(repo) };
    looking = look;
    void look.folder.finally(() => {
      if (looking === look) looking = null;
    });
    return look.folder;
  };
  let pending: NodeJS.Timeout | null = null;
  /** Changes are ignored until then: forever while muted, and for the grace
   *  after `unmute`. */
  let resumeAt = 0;

  const cancelPending = () => {
    if (pending !== null) clearTimeout(pending);
    pending = null;
  };

  const stop = () => {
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
      void Promise.all([at.guard.folder, folderIdentity(at.repo)]).then(([was, now]) => {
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
   *  (#515). */
  const watchOutside = (at: NonNullable<typeof watched>, paths: WatchPath[]) => {
    const globsIn = new Map<string, string[]>();
    for (const { base, glob } of paths) globsIn.set(base, [...(globsIn.get(base) ?? []), glob]);
    for (const [base, globs] of globsIn) {
      // A glob reaching into the folders in `base` (`*/HEAD`) needs a
      // recursive watch too, narrowed to what it names.
      const recursive = globs.some((glob) => glob === "**" || glob.includes("/"));
      const named = globs.length === 1 ? path.join(base, globs[0]) : base;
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
          guard: folderGuard(base, () => {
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
    }
  };

  return {
    start(repo) {
      stop();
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
          guard: folderGuard(repo, () => folderGone(self)),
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
    },
    // A watch on a folder that went away watches what is gone, though its path
    // names a folder again (#523): a disk mounted again, a clone made anew.
    async isWatching(repo) {
      const at = watched;
      if (at === null || at.repo !== repo) return false;
      const [then, now] = await Promise.all([at.guard.folder, lookAt(repo)]);
      return watched === at && then !== null && now === then;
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
