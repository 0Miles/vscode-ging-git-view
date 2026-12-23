/* The recent changes (#763): on the desktop host, every worktree of the
 * repositories on the recently opened list (recentRepos.ts) — a linked one
 * the app never opened too — by when each last changed (core's
 * `worktreeActivity`), the last first. Worked out when asked, off the
 * caller's thread; nothing of it is kept across sessions. */

import type { WorktreeActivity } from "@ging/core/backend/queries/worktreeActivity";
import { answerBy } from "@ging/core/backend/utils/promise";
import { isUsableRepoPathAsync } from "@ging/core/backend/utils/repoPath";
import { abbrevCommit } from "@ging/core/backend/utils/string";
import { listedWorktreeUnusable, type RepoIdentity } from "@ging/core/extension/repoWorktrees";
import type { HostLogger } from "@ging/core/host/ports";
import type { RecentChangeEntry } from "@ging/webview/desktop/welcome/protocol";

import type { RecentRepos } from "./recentRepos";

/** How long a worktree's folder may take to say that it is there: one on a
 *  network share gone away must not hold the list back for ever. */
const FOLDER_TIMEOUT_MS = 5000;

export type RecentChanges = {
  /** The worktrees as last worked out, less those of a repository no longer
   *  on the recent list, or found gone, each repository named as that list
   *  names it now; null until worked out once. */
  list(): RecentChangeEntry[] | null;
  /** Work them out again, without holding the caller; told through
   *  `onChange`. Asked while that is under way, it is done once more after:
   *  what it has read already may have changed. */
  check(): void;
  dispose(): void;
};

type RecentChangesDeps = {
  recent: Pick<RecentRepos, "list">;
  /** The worktrees git lists for the repository at `folder`; null when git
   *  cannot say. */
  identify: (folder: string) => Promise<Pick<RepoIdentity, "worktrees"> | null>;
  /** When `worktree` last changed. */
  activity: (worktree: string) => Promise<WorktreeActivity>;
  /** Whether a folder is there: one git lists may not be and still not be
   *  prunable — a locked worktree's, on a disk not mounted now. */
  isUsable?: (folder: string) => Promise<boolean>;
  /** The worktrees were worked out: `list` has them. */
  onChange: () => void;
};

/** The one changed last first, one nothing tells of last. Equals stay as they
 *  are: `toSorted` is stable. */
function byLastChange(a: RecentChangeEntry, b: RecentChangeEntry): number {
  if (a.changedAt === null || b.changedAt === null) {
    return Number(a.changedAt === null) - Number(b.changedAt === null);
  }
  return b.changedAt - a.changedAt;
}

export function createRecentChanges({
  recent,
  identify,
  activity,
  isUsable = isUsableRepoPathAsync,
  onChange
}: RecentChangesDeps): RecentChanges {
  let last: RecentChangeEntry[] | null = null;
  /** Folders being looked at now, some since an earlier run. */
  const looking = new Set<string>();
  let checking = false;
  let checkAgain = false;
  let disposed = false;

  /** Whether `folder` is there; null when it does not say in time, or a look
   *  at it from an earlier run has still not ended. Such a look holds one of
   *  the few threads every read of the disk shares, so no other is started
   *  beside it. */
  const usable = async (folder: string): Promise<boolean | null> => {
    if (looking.has(folder)) return null;
    looking.add(folder);
    const look = isUsable(folder).finally(() => looking.delete(folder));
    return answerBy(Date.now() + FOLDER_TIMEOUT_MS, look);
  };

  /** What `worktree` did last; null when its folder is not there, or does not
   *  say so in time. */
  const activityOf = async (worktree: string): Promise<WorktreeActivity | null> =>
    (await usable(worktree)) === true ? activity(worktree) : null;

  /** Every worktree there is to list, each once: the recent list's order,
   *  then git's, where nothing else orders them. */
  const workOut = async (): Promise<RecentChangeEntry[]> => {
    const repos = recent.list().filter((repo) => !repo.missing);
    const listed = await Promise.all(
      repos.map(async (repo) => {
        const identity = await identify(repo.path).catch(() => null);
        const worktrees = identity?.worktrees ?? [];
        return { repo, worktrees: worktrees.filter((one) => listedWorktreeUnusable(one) === null) };
      })
    );
    const folders = new Set(listed.flatMap(({ worktrees }) => worktrees.map((one) => one.path)));
    const activities = new Map(
      await Promise.all(
        [...folders].map(
          async (folder) => [folder, await activityOf(folder).catch(() => null)] as const
        )
      )
    );
    const seen = new Set<string>();
    return listed
      .flatMap(({ repo, worktrees }) =>
        worktrees.flatMap((one) => {
          const did = activities.get(one.path) ?? null;
          const branch = one.branch ?? abbrevCommit(one.head ?? "");
          return did === null
            ? []
            : [{ path: one.path, repo: repo.path, name: repo.name, branch, ...did }];
        })
      )
      .filter((entry) => !seen.has(entry.path) && seen.add(entry.path))
      .toSorted(byLastChange);
  };

  const check = () => {
    if (disposed) return;
    if (checking) {
      checkAgain = true;
      return;
    }
    checking = true;
    void workOut().then((entries) => {
      checking = false;
      if (disposed) return;
      last = entries;
      onChange();
      if (!checkAgain) return;
      checkAgain = false;
      check();
    });
  };

  return {
    list: () => {
      if (last === null) return null;
      const names = new Map(
        recent.list().flatMap((repo) => (repo.missing ? [] : [[repo.path, repo.name] as const]))
      );
      return last.flatMap((entry) => {
        const name = names.get(entry.repo);
        return name === undefined ? [] : [{ ...entry, name }];
      });
    },
    check,
    dispose: () => {
      disposed = true;
    }
  };
}

/** Open `worktree` as the page asks — if it is one of `sent`, the list that
 *  page was sent last: a page is not to be taken at its word. */
export function openIfListed(
  sent: readonly RecentChangeEntry[] | null,
  worktree: string,
  open: (worktree: string) => void,
  logger: Pick<HostLogger, "log">
): void {
  if (sent?.some((entry) => entry.path === worktree)) {
    logger.log(`recent changes: opening ${worktree}`);
    open(worktree);
    return;
  }
  logger.log(`recent changes: ${worktree} is not on the list, not opened`);
}
