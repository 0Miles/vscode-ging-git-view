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
  /** What is watched: the path, the recursive watch on it, and the folder it
   *  named then; and the watches of its git dirs outside it (#514). */
  let watched: {
    repo: string;
    root: fs.FSWatcher;
    folder: Promise<string | null>;
    outside: fs.FSWatcher[];
    /** The look at whether its folder is still there, while one is under way. */
    checking: boolean;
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
    watched?.outside.forEach((w) => w.close());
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

  /**
   * Whether the folder `at` watches is still there, looked at after an event
   * on it, one look at a time. A recursive watch on a folder deleted under it
   * is neither closed nor told an error: on Windows it sends rename events,
   * named by the folder itself, without end (#515). Stopped, then, and said
   * once; a folder there again at the path is another one, as `isWatching`
   * takes it, which `selectRepo` watches anew (#523).
   */
  const checkFolder = (at: NonNullable<typeof watched>) => {
    if (at.checking) return;
    at.checking = true;
    void Promise.all([at.folder, folderIdentity(at.repo)]).then(([then, now]) => {
      at.checking = false;
      // Not there, or another folder there: one never told apart at the
      // start is not taken for gone while a folder is there.
      const gone = now === null || (then !== null && now !== then);
      if (watched !== at || !gone) return;
      stop();
      onError(`Stopped watching ${at.repo}: the folder is not there any more`);
      if (Date.now() >= resumeAt) onRepoChange();
    });
  };

  /** Watch `paths`, outside `at.repo`'s folder, for as long as `at` is
   *  watched. A file is watched through its folder, without recursion; the
   *  branches (`**`) with it. A folder that is not there — a reflog not kept,
   *  a submodule with no worktrees — is not watched, and not said. */
  const watchOutside = (at: NonNullable<typeof watched>, paths: WatchPath[]) => {
    for (const { base, glob } of paths) {
      try {
        const recursive = glob === "**";
        const watcher = fs.watch(base, { recursive }, (_event, file) => {
          if (recursive || glob === "*" || file === null || file === glob) changed();
        });
        watcher.on("error", (e) => {
          onError(`Stopped watching ${path.join(base, glob)}: ${String(e)}`);
          watcher.close();
        });
        at.outside.push(watcher);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
          onError(`Cannot watch ${path.join(base, glob)}: ${String(e)}`);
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
          checkFolder(at);
          if (file !== null && !isWatchedRepoPath(file.replace(/\\/g, "/"))) return;
          changed();
        });
        root.on("error", (e) => {
          onError(`Stopped watching ${repo}: ${String(e)}`);
          if (watched?.root === root) stop();
        });
        // A look of its own: one already under way may have begun before
        // the folder now there.
        at = { repo, root, folder: folderIdentity(repo), outside: [], checking: false };
        watched = at;
      } catch (e) {
        onError(`Cannot watch ${repo}: ${String(e)}`);
        return;
      }
      if (outside === undefined) return;
      const started = at;
      void Promise.resolve(outside(repo)).then(
        (paths) => {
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
      const [then, now] = await Promise.all([at.folder, lookAt(repo)]);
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
