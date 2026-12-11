/* The recently opened list (#394): on the desktop host, the repositories the
 * user opened, initialized or named on a command line (GLOSSARY.md's Known
 * repository), in the order they were last opened in. A repository, not each
 * of its worktrees (#506): the known set also holds every worktree a Tab has
 * shown — their graph state is kept there — so the list is the repositories it
 * was told were opened (`opened`, with the main worktree's path), each still
 * in the known set. That list and its order are this module's, kept in
 * `HostStorage`'s workspace tier beside the set itself, and what was last
 * found of each folder on disk. */

import path from "node:path";

import { isUsableRepoPathAsync } from "@ging/core/backend/utils/repoPath";
import { identifyRepository } from "@ging/core/extension/repoWorktrees";
import type { StateStore } from "@ging/core/host/ports";
import type { DesktopRepoSource } from "@ging/desktop/ports/repoSource";
import type { RecentRepoEntry } from "@ging/webview/desktop/welcome/protocol";

/** Its key in the workspace tier, beside core's known repositories: the
 *  repositories, the one opened last first (#506). */
const KEY = "desktopRecentRepositories";
/** Where versions before #506 kept only an order over the known set, which
 *  the list then was: read once, to start `KEY` from. */
const KEY_BEFORE_506 = "desktopRecentRepos";
/** Set, beside `KEY`, while the repositories of the list it started from are
 *  not yet written (#609): `KEY` is written at once, for Open Recent to list
 *  something while git is asked, so it cannot say whether git has answered. A
 *  `Remapping`; a start that finds it set asks again. */
const KEY_REMAPPING = "desktopRecentRepositoriesRemapping";

/** What a quit before git answered must not lose. */
type Remapping = {
  /** The list it started from. */
  from: string[];
  /** What `forget` was told while git was asked, and not opened since. */
  forgotten: string[];
  /** What left the known set while git was asked, otherwise or by `forget`. */
  left: string[];
};

/**
 * How many the list shows, and how many it keeps an order for: about what
 * the Welcome page fits in a window of the app's first size without
 * scrolling, and a bound on the folders looked at on disk each time it shows.
 * A repository past it stays known — its custom name and the graph's state
 * for it are there for when it is opened again, which puts it first — it is
 * only not listed.
 */
export const RECENT_REPOS_SHOWN = 20;

export type RecentRepos = {
  /** The repository `repo` — its main worktree's path, as the known set
   *  spells it — was opened: first in the list now. */
  opened(repo: string): void;
  /** The repositories opened, the one opened last first, each still known;
   *  no more than `RECENT_REPOS_SHOWN`. A repository whose folder was not
   *  there when last looked at (`check`) is listed, and marked. */
  list(): RecentRepoEntry[];
  /** Look at each listed folder on disk again, without holding the caller:
   *  a folder that does not answer (a network share gone away) is left as it
   *  was found last until it does. Told through `onChange` when any is found
   *  otherwise than before. */
  check(): void;
  /** Take `repo` off the list: out of the known set, and of the order. */
  forget(repo: string): void;
  dispose(): void;
};

/** What git says of a folder, as the list asks it (`identify`): its
 *  repository's main worktree — null when it has none (bare) — and every
 *  worktree git lists for that repository, those it would prune included. */
export type RecentIdentity = { main: string | null; worktrees: string[] };

/** `identify` as the main process answers it: git's answer for `folder`;
 *  null when git cannot say. */
export async function recentIdentity(
  folder: string,
  gitPath: string,
  _resolve: (repo: string) => string
): Promise<RecentIdentity | null> {
  const identity = await identifyRepository(folder, gitPath);
  if (identity === null) return null;
  return { main: identity.main, worktrees: identity.worktrees.map((entry) => entry.path) };
}

type RecentReposDeps = {
  store: StateStore;
  repoSource: Pick<DesktopRepoSource, "getRepos" | "addRepo" | "dropRepo" | "onDidChangeRepos">;
  /** The main worktree of the repository `folder` is a worktree of, as git
   *  spells it; null when git cannot say, or the repository has none (bare).
   *  Asked once, of the list a version before #506 left: it opened each
   *  linked worktree as a repository of its own. */
  identify?: (folder: string) => Promise<RecentIdentity | null>;
  /** Whether a folder is there to open: `resolveCurrentRepo`'s test, the one
   *  a Current repository is held to (GLOSSARY.md's Known repository). */
  isUsable?: (folder: string) => Promise<boolean>;
  /** What `list` says changed otherwise than by `opened` or `forget`: what
   *  `check` found differs from what it said, or the list a version before
   *  #506 left now names its repositories. */
  onChange?: () => void;
};

/** The paths `value` lists, each once; null when it is no list. */
function pathList(value: unknown): string[] | null {
  return Array.isArray(value)
    ? [...new Set(value.filter((p): p is string => typeof p === "string"))]
    : null;
}

export function createRecentRepos({
  store,
  repoSource,
  isUsable = isUsableRepoPathAsync,
  identify = async () => null,
  onChange = () => {}
}: RecentReposDeps): RecentRepos {
  /** The paths under `key`, each once; null when it holds no list (nothing
   *  written yet, or a later version's). */
  const read = (key: string): string[] | null => pathList(store.get<unknown>(key, null));
  const keep = (order: string[]) => void store.update(KEY, order.slice(0, RECENT_REPOS_SHOWN));
  /** The `Remapping` a session that ended before git answered left; null
   *  when there is none (or a later version's). */
  const leftOver = ((): Remapping | null => {
    const value = store.get<unknown>(KEY_REMAPPING, null);
    if (typeof value !== "object" || value === null) return null;
    const { from, forgotten, left } = value as Record<string, unknown>;
    const fromList = pathList(from);
    return fromList === null
      ? null
      : { from: fromList, forgotten: pathList(forgotten) ?? [], left: pathList(left) ?? [] };
  })();
  /** What the linked worktrees are to stand for their repositories in:
   *  nothing once that is written. Read before the list was ever written, it
   *  is what the list of versions before #506 showed — its order, then the
   *  known repositories it had none for, in path order — taken once, before
   *  this session's Tabs add any worktree to the known set. After a session
   *  that ended before git answered, it is the list `KEY` holds — what that
   *  session was told was opened first — then the rest of the one it started
   *  from, which an opening may have pushed out of `KEY`. */
  const started = ((): Remapping => {
    const current = read(KEY);
    if (current !== null) {
      if (leftOver === null) return { from: [], forgotten: [], left: [] };
      return { ...leftOver, from: [...new Set([...current, ...leftOver.from])] };
    }
    const known = repoSource.getRepos();
    const ordered = (read(KEY_BEFORE_506) ?? []).filter((p) => Object.hasOwn(known, p));
    const rest = Object.keys(known).filter((p) => !ordered.includes(p));
    const list = [...ordered, ...rest].slice(0, RECENT_REPOS_SHOWN);
    keep(list);
    return { from: list, forgotten: [], left: [] };
  })();
  const startedFrom = started.from;
  // What it started from stands in for a write the store has not taken.
  const kept = (): string[] => read(KEY) ?? startedFrom;
  /** What `opened` was told since the list started, the one opened last
   *  first: ahead of the earlier list, whatever git says of it. */
  let openedSince: string[] = [];
  /** Not to come back as the repository a listed worktree stands for, nor
   *  as itself: `Remapping`'s. What left the known set may, once back. */
  const forgotten = new Set(started.forgotten);
  const left = new Set(started.left);
  let remapping = startedFrom.length > 0;
  let disposed = false;
  /** Write down, while git is asked, what a quit before it answers must not
   *  lose. */
  const mark = () => {
    if (!remapping) return;
    const remap: Remapping = { from: startedFrom, forgotten: [...forgotten], left: [...left] };
    void store.update(KEY_REMAPPING, remap);
  };
  /** The known set as last heard, to tell what leaves it. */
  let knownBefore = new Set(Object.keys(repoSource.getRepos()));
  /** While the earlier list's repositories join the known set: an order
   *  written ahead of them is not an order of repositories it dropped. */
  let joining = false;
  // Each linked worktree the earlier list held stands for its repository:
  // its main worktree takes its place, known from now on, once git has said
  // so. What was opened meanwhile stays first. Whatever left the known set,
  // or was forgotten, while git was asked — in this session or one that
  // ended before git answered — stays out: weighed as the set is when git
  // answers, not as it was when asked. The order is written before
  // they join the known set, so that whatever hears of the set's change (the
  // main process's Open Recent menu) lists them; and told after, for when
  // every one of them was known already and the set did not change.
  if (remapping) {
    mark();
    void Promise.all(
      startedFrom.map((p) =>
        identify(p).then(
          (identity) => identity?.main ?? null,
          () => null
        )
      )
    ).then((mains) => {
      if (disposed) return;
      remapping = false;
      const known = repoSource.getRepos();
      const stays = (p: string) => Object.hasOwn(known, p) && !forgotten.has(p);
      const out = (p: string) => forgotten.has(p) || (left.has(p) && !Object.hasOwn(known, p));
      const mapped = startedFrom.flatMap((p, i) => {
        const main = mains[i] ?? p;
        return stays(p) && !out(main) ? [main] : [];
      });
      const order = [...new Set([...openedSince.filter(stays), ...mapped])].slice(
        0,
        RECENT_REPOS_SHOWN
      );
      const before = kept();
      if (order.length !== before.length || order.some((p, i) => p !== before[i])) {
        keep(order);
        joining = true;
        try {
          for (const main of mapped) repoSource.addRepo(main);
        } finally {
          joining = false;
        }
        onChange();
      }
      void store.update(KEY_REMAPPING, undefined);
    });
  } else if (store.get<unknown>(KEY_REMAPPING, undefined) !== undefined) {
    void store.update(KEY_REMAPPING, undefined);
  }
  /** Folders found not there when last looked at. */
  const missing = new Set<string>();
  /** Folders being looked at now: one look at a time each. */
  const looking = new Set<string>();

  const listed = (): string[] => {
    const known = repoSource.getRepos();
    return kept()
      .filter((p) => Object.hasOwn(known, p))
      .slice(0, RECENT_REPOS_SHOWN);
  };

  // A repository that leaves the set leaves the order, whatever dropped it.
  const changed = repoSource.onDidChangeRepos((repos) => {
    if (joining) return;
    if (remapping) {
      const gone = [...knownBefore].filter((p) => !Object.hasOwn(repos, p) && !left.has(p));
      knownBefore = new Set(Object.keys(repos));
      for (const p of gone) left.add(p);
      if (gone.length > 0) mark();
    }
    const order = kept();
    if (order.some((p) => !Object.hasOwn(repos, p))) {
      keep(order.filter((p) => Object.hasOwn(repos, p)));
    }
    for (const p of missing) if (!Object.hasOwn(repos, p)) missing.delete(p);
  });

  return {
    opened: (repo) => {
      openedSince = [repo, ...openedSince.filter((p) => p !== repo)];
      if (forgotten.delete(repo)) mark();
      const known = repoSource.getRepos();
      keep([repo, ...kept().filter((p) => p !== repo && Object.hasOwn(known, p))]);
    },
    list: () => {
      const known = repoSource.getRepos();
      return listed().map((p) => ({
        path: p,
        name: known[p].customName || path.basename(p),
        missing: missing.has(p)
      }));
    },
    check: () => {
      for (const folder of listed()) {
        if (looking.has(folder)) continue;
        looking.add(folder);
        void isUsable(folder).then((usable) => {
          looking.delete(folder);
          if (usable === !missing.has(folder)) return;
          if (usable) missing.delete(folder);
          else missing.add(folder);
          onChange();
        });
      }
    },
    forget: (repo) => {
      openedSince = openedSince.filter((p) => p !== repo);
      if (remapping) {
        forgotten.add(repo);
        mark();
      }
      repoSource.dropRepo(repo);
      keep(kept().filter((p) => p !== repo));
    },
    dispose: () => {
      disposed = true;
      changed.dispose();
    }
  };
}
