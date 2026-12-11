/* Which Tab shows a worktree, as every Worktrees view asks of each row it
 * sends (#516, #510) — without the disk on the main process's thread (#613).
 *
 * A Tab's worktree is spelled as the window resolved it when the Tab opened;
 * git lists a worktree in its own spelling, which may be another: a link to
 * the folder, on Windows a short name or another letter case. Resolving the
 * two to one on every send, for every row, asked the disk on the main
 * process's thread — a known repository on a network share gone off line
 * held the window up. Instead the folders' real paths are learned off that
 * thread, once each — the listed worktrees, the Tabs' and the known
 * repositories' — when a listing lands and when the Tabs or the known
 * repositories change; a row is told by its spelling as listed, or by a
 * real path learned. A spelling not learned yet is told only by its string
 * until it is, and the views mark again once it is (`onLearned`). */

import {
  REALPATH_RETRY_MS,
  type RealpathInBackground,
  realpathInBackground
} from "@ging/core/backend/utils/repoMatch";

import { isRepoTab, type RepoTab, type TabPageLike, type TabWindow } from "./tabWindow";
import { tabAskingOn } from "./worktreeRemovable";

export type TabsShowingDeps<V, P extends TabPageLike, W extends TabPageLike> = {
  /** The window, while there is one. Its `resolve` is never asked here: it
   *  asks the disk on the main process's thread. */
  window(): Pick<TabWindow<V, P, W>, "tabs"> | null;
  /** The known repositories (`RepoSource.getRepos`): spellings the window's
   *  `resolve` answers with too, as the remover's `asking` does (#620). */
  known(): readonly string[];
  /** A folder's real path, off the main process's thread; null when it
   *  cannot be resolved. Core's `realpathInBackground` — the OS's, then
   *  Node's own where the OS's fails, as `resolve` resolves — unless a test
   *  says. */
  realpath?: RealpathInBackground;
  /** A real path was learned (`learn`): the Worktrees views mark again. */
  onLearned(): void;
  /** The time, in milliseconds: `Date.now` unless a test says. */
  now?: () => number;
};

export type TabsShowing<V, P extends TabPageLike> = {
  /** Learn, off the main process's thread, the real paths of `folders` — as
   *  a listing that landed lists them — of every Tab's worktree and of the
   *  known repositories, each not learned yet; `onLearned` once a new one is
   *  in. Settles once they are. */
  learn(folders: readonly string[]): Promise<void>;
  /** Whether a repository's Tab other than one `own` tells shows the
   *  worktree at `worktree`: spelled alike, or learned to be one folder. */
  shownElsewhere(worktree: string, own: (tab: RepoTab<V, P>) => boolean): boolean;
  /** Whether the Tab showing the worktree at `worktree`, or a folder in it,
   *  waits for an answer, `asking` telling of each Tab: the rule the remover
   *  refuses by (`tabAskingOn`, #620), the worktree spelled as the Tab
   *  spells it as far as learned. */
  asking(worktree: string, asking: (tab: RepoTab<V, P>) => boolean): boolean;
};

export function createTabsShowing<V, P extends TabPageLike, W extends TabPageLike>(
  deps: TabsShowingDeps<V, P, W>
): TabsShowing<V, P> {
  const realpath = deps.realpath ?? realpathInBackground;
  /** Each folder's real path, by its spelling, once learned. */
  const real = new Map<string, string>();
  /** The spellings being resolved now: asked once at a time. */
  const resolving = new Set<string>();
  /** When each spelling last failed to resolve: not asked again within
   *  `REALPATH_RETRY_MS`, as a share off line would keep a thread waiting
   *  each time (#522). */
  const failedAt = new Map<string, number>();
  const now = deps.now ?? Date.now;

  const repoTabs = (): RepoTab<V, P>[] =>
    (deps.window()?.tabs.list() ?? []).filter(isRepoTab) as RepoTab<V, P>[];

  /** The Tabs' worktrees, as each Tab spells its own. */
  const tabSpellings = () => repoTabs().map((tab) => tab.content.worktree);

  /** Whether `a` and `b` name one folder, as far as learned: never the disk. */
  const same = (a: string, b: string): boolean => {
    if (a === b) return true;
    const realA = real.get(a);
    return realA !== undefined && realA === real.get(b);
  };

  const learn = async (folders: readonly string[]): Promise<void> => {
    const asked = [...folders, ...tabSpellings(), ...deps.known()].filter(
      (folder) =>
        !real.has(folder) &&
        !resolving.has(folder) &&
        now() - (failedAt.get(folder) ?? -Infinity) >= REALPATH_RETRY_MS
    );
    const fresh = [...new Set(asked)];
    for (const folder of fresh) resolving.add(folder);
    const learned = await Promise.all(
      fresh.map(async (folder) => {
        const found = await realpath(folder).catch(() => null);
        resolving.delete(folder);
        // Tried again once the retry time is up: the disk may be back.
        if (found === null) {
          failedAt.set(folder, now());
          return false;
        }
        failedAt.delete(folder);
        real.set(folder, found);
        return true;
      })
    );
    if (learned.includes(true)) deps.onLearned();
  };

  return {
    learn,
    shownElsewhere: (worktree, own) =>
      repoTabs().some((tab) => !own(tab) && same(tab.content.worktree, worktree)),
    asking: (worktree, asking) => {
      const window = deps.window();
      if (window === null) return false;
      // The worktree as the window's `resolve` would spell it — a Tab's
      // spelling, or a known repository's — from what was learned.
      const spellings = [...tabSpellings(), ...deps.known()];
      const spelled = spellings.includes(worktree)
        ? worktree
        : (spellings.find((folder) => same(folder, worktree)) ?? worktree);
      return (
        tabAskingOn({ tabs: window.tabs, resolve: () => spelled }, worktree, asking) !== undefined
      );
    }
  };
}
