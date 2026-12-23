/* The recent changes (#763): on the desktop host, every worktree of the
 * repositories on the recently opened list (recentRepos.ts) — a linked one
 * the app never opened too — by when each last changed (core's
 * `worktreeActivity`), the last first. Worked out when asked, off the
 * caller's thread, a few at once and not again within half a minute (#764);
 * kept in memory only, nothing of it across sessions. */

import type { WorktreeActivity } from "@ging/core/backend/queries/worktreeActivity";
import { answerBy, evalPromises } from "@ging/core/backend/utils/promise";
import { isUsableRepoPathAsync } from "@ging/core/backend/utils/repoPath";
import { abbrevCommit } from "@ging/core/backend/utils/string";
import { listedWorktreeUnusable, type RepoIdentity } from "@ging/core/extension/repoWorktrees";
import type { HostLogger } from "@ging/core/host/ports";
import type { RecentChangeEntry } from "@ging/webview/desktop/welcome/protocol";

import type { RecentRepos } from "./recentRepos";

/** How many repositories, and then worktrees, are asked of at once: 20
 *  repositories with worktrees of their own must not start a git for each.
 *  Each runs one git at a time, so no more gits run either (#764). */
const ASKED_AT_ONCE = 4;

/** How long what was worked out of a repository stands before it is worked
 *  out again (#764), and what a scan directory was found to hold before it is
 *  scanned again (#765): going back and forth between Tabs must not ask git
 *  each time. */
export const STANDS_FOR_MS = 30_000;

/** How long a worktree's folder may take to say that it is there: one on a
 *  network share gone away must not hold the list back for ever. */
const FOLDER_TIMEOUT_MS = 5000;

export type RecentChanges = {
  /** The worktrees as last worked out, less those of a repository no longer
   *  on the recent list, or found gone, each repository named as that list
   *  names it now; null until worked out once. */
  list(): RecentChangeEntry[] | null;
  /** Work them out again, without holding the caller — those of each
   *  repository last worked out `STANDS_FOR_MS` ago or more, or never — told
   *  through `onChange` once all are; nothing is told with none to work out.
   *  Asked while that is under way, a repository come on the list meanwhile
   *  is worked out after. */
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
  /** The time it is, in epoch ms. */
  now?: () => number;
  /** The worktrees were worked out: `list` has them. */
  onChange: () => void;
};

/** What was worked out of one repository: its worktrees, as git lists them,
 *  and when (epoch ms). Its name is the recent list's to say. */
type WorkedOut = { at: number; entries: Omit<RecentChangeEntry, "name">[] };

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
  now = Date.now,
  onChange
}: RecentChangesDeps): RecentChanges {
  /** By the repository's path on the recent list. */
  const workedOut = new Map<string, WorkedOut>();
  /** Folders being looked at now, some since an earlier run. */
  const looking = new Set<string>();
  /** The list was worked out once, if only to be empty. */
  let once = false;
  let checking = false;
  let checkAgain = false;
  let disposed = false;

  /** The listed repositories to work out now. */
  const due = (): string[] =>
    recent.list().flatMap(({ path, missing }) => {
      const at = workedOut.get(path)?.at;
      const passed = at === undefined ? Infinity : now() - at;
      // Less than none: the clock was set back, and says nothing.
      return missing || (passed >= 0 && passed < STANDS_FOR_MS) ? [] : [path];
    });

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

  /** Work out every worktree of `repos`, each worktree once though two of
   *  them have it. */
  const workOut = async (repos: string[]): Promise<void> => {
    const listed = await evalPromises(repos, ASKED_AT_ONCE, async (repo) => {
      const identity = await identify(repo).catch(() => null);
      const worktrees = identity?.worktrees ?? [];
      return { repo, worktrees: worktrees.filter((one) => listedWorktreeUnusable(one) === null) };
    });
    const folders = new Set(listed.flatMap(({ worktrees }) => worktrees.map((one) => one.path)));
    const activities = new Map(
      await evalPromises(
        [...folders],
        ASKED_AT_ONCE,
        async (folder) => [folder, await activityOf(folder).catch(() => null)] as const
      )
    );
    const at = now();
    for (const { repo, worktrees } of listed) {
      const entries = worktrees.flatMap((one) => {
        const did = activities.get(one.path) ?? null;
        const branch = one.branch ?? abbrevCommit(one.head ?? "");
        return did === null ? [] : [{ path: one.path, repo, branch, ...did }];
      });
      workedOut.set(repo, { at, entries });
    }
    const kept = new Set(recent.list().map((repo) => repo.path));
    for (const repo of workedOut.keys()) if (!kept.has(repo)) workedOut.delete(repo);
  };

  const check = () => {
    if (disposed) return;
    if (checking) {
      checkAgain = true;
      return;
    }
    const repos = due();
    if (once && repos.length === 0) return;
    checking = true;
    void workOut(repos).then(() => {
      checking = false;
      if (disposed) return;
      once = true;
      onChange();
      if (!checkAgain) return;
      checkAgain = false;
      check();
    });
  };

  return {
    // Every worktree there is to list, each once: the recent list's order,
    // then git's, where nothing else orders them.
    list: () => {
      if (!once) return null;
      const seen = new Set<string>();
      return recent
        .list()
        .flatMap(({ path, name, missing }) =>
          missing
            ? []
            : (workedOut.get(path)?.entries ?? []).map((entry) => Object.assign({ name }, entry))
        )
        .filter((entry) => !seen.has(entry.path) && seen.add(entry.path))
        .toSorted(byLastChange);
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
