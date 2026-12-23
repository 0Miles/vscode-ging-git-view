/* The recent changes (#763): on the desktop host, every worktree of the
 * repositories on the recently opened list (recentRepos.ts) and of those found
 * in the scan directories (scanDirectories.ts, #765) — a linked one the app
 * never opened too — by when each last changed (core's
 * `worktreeActivity`), the last first. Worked out when asked, off the
 * caller's thread, a few at once and not again within half a minute (#764);
 * kept in memory only, nothing of it across sessions. */

import path from "node:path";

import type { WorktreeActivity } from "@ging/core/backend/queries/worktreeActivity";
import { answerBy, evalPromises } from "@ging/core/backend/utils/promise";
import { isUsableRepoPathAsync } from "@ging/core/backend/utils/repoPath";
import { abbrevCommit } from "@ging/core/backend/utils/string";
import { listedWorktreeUnusable, type RepoIdentity } from "@ging/core/extension/repoWorktrees";
import type { HostLogger } from "@ging/core/host/ports";
import type { RecentChangeEntry } from "@ging/webview/desktop/welcome/protocol";

import type { RecentRepos } from "./recentRepos";
import type { ScanDirectories } from "./scanDirectories";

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
  /** The worktrees as last worked out, less those of a repository neither on
   *  the recent list, or found gone, nor in a scan directory any more, each
   *  repository named as that list names it now; null until worked out once,
   *  and while there are none but a scan, or what it found, is still to be. */
  list(): RecentChangeEntry[] | null;
  /** Work them out again, without holding the caller — those of each
   *  repository last worked out `STANDS_FOR_MS` ago or more, or never, or of
   *  every one when asked `anew` — told through `onChange` once all are;
   *  nothing is told with none to work out. Asked while that is under way, a
   *  repository come on the list meanwhile, or every one, is worked out
   *  after. */
  check(anew?: boolean): void;
  /** Have the worktrees of each repository never worked out on the list, by
   *  what git lists alone (#766): when they last changed is only looked at as
   *  a new tab's page shows them (`check`). Told as `check` tells. */
  findNew(): void;
  dispose(): void;
};

type RecentChangesDeps = {
  recent: Pick<RecentRepos, "list">;
  scanned: Pick<ScanDirectories, "repos" | "pending">;
  /** The repository at `folder`, and the worktrees git lists for it; null
   *  when git cannot say. */
  identify: (folder: string) => Promise<RepoIdentity | null>;
  /** What a scanned repository not on the recent list is called: its custom
   *  name, when it was known once, or its folder's. */
  nameOf?: (repo: string) => string;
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

/** What was worked out of one repository: which it is and its main worktree
 *  (`RepoIdentity`; both null when git could not say), its worktrees, as git
 *  lists them, and when (epoch ms), null while only `findNew` has seen it.
 *  Its name is the recent list's to say. */
type WorkedOut = {
  at: number | null;
  key: string | null;
  main: string | null;
  entries: Omit<RecentChangeEntry, "repo" | "name">[];
};

/** Which repositories to work out: those never worked out, for `findNew`;
 *  those worked out `STANDS_FOR_MS` ago or more, too; or every one. Each
 *  covers the ones before it. */
const ASKED = ["new", "due", "all"] as const;
type Asked = (typeof ASKED)[number];

/** The one of the two that covers the other. */
const wider = (a: Asked, b: Asked): Asked => (ASKED.indexOf(a) > ASKED.indexOf(b) ? a : b);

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
  scanned,
  identify,
  activity,
  isUsable = isUsableRepoPathAsync,
  nameOf = (repo) => path.posix.basename(repo),
  now = Date.now,
  onChange
}: RecentChangesDeps): RecentChanges {
  /** By the repository's path on the recent list, or as a scan found it. */
  const workedOut = new Map<string, WorkedOut>();
  /** Folders being looked at now, some since an earlier run. */
  const looking = new Set<string>();
  /** The list was worked out once, if only to be empty. */
  let once = false;
  let checking = false;
  /** What was asked for while checking, to do after. */
  let again: Asked | null = null;
  let disposed = false;

  /** The repositories there are, each path once: the recent list's, less
   *  those found gone, with the name it has for each; then the scanned ones,
   *  which are named once it is known which they are (null). */
  const sources = (): { folder: string; name: string | null }[] => {
    const opened = recent
      .list()
      .flatMap((repo) => (repo.missing ? [] : [{ folder: repo.path, name: repo.name }]));
    const listed = new Set(opened.map((repo) => repo.folder));
    const found = scanned.repos().filter((folder) => !listed.has(folder));
    return [...opened, ...found.map((folder) => ({ folder, name: null }))];
  };

  /** The repositories to work out now. */
  const due = (asked: Asked): string[] =>
    sources().flatMap(({ folder }) => {
      const known = workedOut.get(folder);
      if (known === undefined || asked === "all") return [folder];
      if (asked === "new") return [];
      const passed = known.at === null ? Infinity : now() - known.at;
      // Less than none: the clock was set back, and says nothing.
      return passed >= 0 && passed < STANDS_FOR_MS ? [] : [folder];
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

  /** What `worktree` did last — nothing told of it unless `timed` — null when
   *  its folder is not there, or does not say so in time. */
  const activityOf = async (worktree: string, timed: boolean): Promise<WorktreeActivity | null> => {
    if ((await usable(worktree)) !== true) return null;
    return timed ? activity(worktree) : { changedAt: null, dirty: null };
  };

  /** Work out every worktree of `repos`, each worktree once though two of
   *  them have it; `timed`, with when each last changed. */
  const workOut = async (repos: string[], timed: boolean): Promise<void> => {
    const listed = await evalPromises(repos, ASKED_AT_ONCE, async (repo) => {
      const identity = await identify(repo).catch(() => null);
      const worktrees = identity?.worktrees ?? [];
      return {
        repo,
        key: identity?.key ?? null,
        main: identity?.main ?? null,
        worktrees: worktrees.filter((one) => listedWorktreeUnusable(one) === null)
      };
    });
    const folders = new Set(listed.flatMap(({ worktrees }) => worktrees.map((one) => one.path)));
    const activities = new Map(
      await evalPromises(
        [...folders],
        ASKED_AT_ONCE,
        async (folder) => [folder, await activityOf(folder, timed).catch(() => null)] as const
      )
    );
    const at = timed ? now() : null;
    for (const { repo, key, main, worktrees } of listed) {
      const entries = worktrees.flatMap((one) => {
        const did = activities.get(one.path) ?? null;
        const branch = one.branch ?? abbrevCommit(one.head ?? "");
        return did === null ? [] : [{ path: one.path, branch, ...did }];
      });
      workedOut.set(repo, { at, key, main, entries });
    }
    const kept = new Set([...recent.list().map((repo) => repo.path), ...scanned.repos()]);
    for (const repo of workedOut.keys()) if (!kept.has(repo)) workedOut.delete(repo);
  };

  const run = (asked: Asked) => {
    if (disposed) return;
    if (checking) {
      again = wider(again ?? asked, asked);
      return;
    }
    const repos = due(asked);
    if ((once || asked === "new") && repos.length === 0) return;
    checking = true;
    void workOut(repos, asked !== "new").then(() => {
      checking = false;
      if (disposed) return;
      once = true;
      onChange();
      if (again === null) return;
      const next = again;
      again = null;
      run(next);
    });
  };

  return {
    // Every worktree there is to list, each once: the recent list's order,
    // then the scans', then git's, where nothing else orders them.
    list: () => {
      if (!once) return null;
      const repos = sources();
      /** How each repository is listed, by its key: as the first of the paths
       *  it is there by. */
      const listedAs = new Map<string, { repo: string; name: string }>();
      const seen = new Set<string>();
      const entries = repos
        .flatMap(({ folder, name }) => {
          const known = workedOut.get(folder);
          if (known === undefined) return [];
          const repo = name === null ? (known.main ?? folder) : folder;
          const as = listedAs.get(known.key ?? folder) ?? { repo, name: name ?? nameOf(repo) };
          listedAs.set(known.key ?? folder, as);
          return known.entries.map((entry) => Object.assign({}, as, entry));
        })
        .filter((entry) => !seen.has(entry.path) && seen.add(entry.path))
        .toSorted(byLastChange);
      // None yet, as far as is known: not to be said to be none.
      const more = scanned.pending() || repos.some(({ folder }) => !workedOut.has(folder));
      return entries.length === 0 && more ? null : entries;
    },
    check: (anew = false) => run(anew ? "all" : "due"),
    findNew: () => run("new"),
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
