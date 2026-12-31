/* The recent changes (#763): on the desktop host, every worktree of the
 * repositories on the recently opened list (recentRepos.ts) and of those found
 * in the scan directories (scanDirectories.ts, #765) — a linked one the app
 * never opened too — by when each last changed (core's
 * `worktreeActivity`), the last first. Worked out when asked, off the
 * caller's thread, a few at once and not again within half a minute (#764);
 * kept in memory only, nothing of it across sessions. */

import path from "node:path";

import type { WorktreeActivity } from "@ging/core/backend/queries/worktreeActivity";
import { getPathFromStr } from "@ging/core/backend/utils/path";
import { answerBy, evalPromises } from "@ging/core/backend/utils/promise";
import {
  type RealpathInBackground,
  realpathInBackground
} from "@ging/core/backend/utils/repoMatch";
import { isUsableRepoPathAsync } from "@ging/core/backend/utils/repoPath";
import { abbrevCommit } from "@ging/core/backend/utils/string";
import { listedWorktreeUnusable, type RepoIdentity } from "@ging/core/extension/repoWorktrees";
import type { HostLogger } from "@ging/core/host/ports";
import type { WorktreeEntry } from "@ging/shared/backend/types";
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
  /** The scans found otherwise than before (#766). What they found and was
   *  never worked out is listed, by what git lists alone: when it last changed
   *  is only looked at as a new tab's page shows it (`check`). What they find
   *  no more is looked at, and listed no more, whichever repository listed
   *  it, once it is found not to be there. Told as `check` tells. */
  findNew(): void;
  dispose(): void;
};

type RecentChangesDeps = {
  recent: Pick<RecentRepos, "list">;
  scanned: Pick<ScanDirectories, "list" | "repos" | "pending" | "answers">;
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
  /** Told what `findNew` made of the scans. */
  logger?: Pick<HostLogger, "log">;
  /** The path the OS gives a folder; null when it cannot say. Asked of what a
   *  scan has just found, where git spells it otherwise. */
  realpath?: RealpathInBackground;
  /** The worktrees were worked out: `list` has them. */
  onChange: () => void;
};

/** What was worked out of one repository: which it is and its main worktree
 *  (`RepoIdentity`; both null when git could not say), the folder it is known
 *  by as git lists it (`own`), its worktrees, as git lists them, and when
 *  (epoch ms), null while only `findNew` has seen it.
 *  Its name is the recent list's to say. */
type WorkedOut = {
  at: number | null;
  key: string | null;
  main: string | null;
  own: string;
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

/** Whether `folder` is `directory`, or somewhere in it. */
const isIn = (directory: string, folder: string): boolean =>
  folder === directory || folder.startsWith(directory.endsWith("/") ? directory : `${directory}/`);

export function createRecentChanges({
  recent,
  scanned,
  identify,
  activity,
  isUsable = isUsableRepoPathAsync,
  nameOf = (repo) => path.posix.basename(repo),
  now = Date.now,
  logger,
  realpath = realpathInBackground,
  onChange
}: RecentChangesDeps): RecentChanges {
  /** By the repository's path on the recent list, or as a scan found it. */
  const workedOut = new Map<string, WorkedOut>();
  /** Folders being looked at now, some since an earlier run: the look. */
  const looking = new Map<string, Promise<boolean>>();
  /** What scans found through a link, whose real path the OS is being asked
   *  for: how git lists each. And that of those it told too late, for the next
   *  who asks. */
  const resolving = new Map<string, Promise<string>>();
  const cameLate = new Map<string, string>();
  /** The list was worked out once, if only to be empty. */
  let once = false;
  let checking = false;
  /** What was asked for while checking, to do after. */
  let again: Asked | null = null;
  let disposed = false;
  /** What the scans had found when `findNew` was asked last, and what they
   *  had before in a scan directory that does not answer since. */
  let foundLast = new Set<string>();
  /** What they find no more, to be looked at: it may have been deleted, or
   *  only be out of their way now, in a folder that became a repository, say.
   *  Each as git lists it. One at a time, for a look at a disk that does not
   *  answer holds a thread. */
  const left = new Map<string, string>();
  let lookingAtLeft = false;
  /** What of it is not there, and what was listed in that, as git lists each:
   *  not listed, though another worktree of the repository still lists it,
   *  till worked out anew or found again. */
  const gone = new Set<string>();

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
  const due = (asked: Asked): string[] => {
    // Only what a scan has just read: no other folder is looked at while no
    // page shows, for on a disk that does not answer each look holds a thread.
    if (asked === "new") {
      return scanned.repos().filter((folder) => !workedOut.has(folder) && !resolving.has(folder));
    }
    return sources().flatMap(({ folder }) => {
      const known = workedOut.get(folder);
      if (known === undefined || asked === "all") return [folder];
      const passed = known.at === null ? Infinity : now() - known.at;
      // Less than none: the clock was set back, and says nothing.
      return passed >= 0 && passed < STANDS_FOR_MS ? [] : [folder];
    });
  };

  /** Look at `folder`, which nothing else does now: whether it is there. */
  const look = (folder: string): Promise<boolean> => {
    const under = isUsable(folder).finally(() => looking.delete(folder));
    looking.set(folder, under);
    return under;
  };

  /** Whether `folder` is there; null when it does not say in time, or a look
   *  at it from an earlier run has still not ended. Such a look holds one of
   *  the few threads every read of the disk shares, so no other is started
   *  beside it. */
  const usable = async (folder: string): Promise<boolean | null> => {
    if (looking.has(folder)) return null;
    return answerBy(Date.now() + FOLDER_TIMEOUT_MS, look(folder));
  };

  /** What `worktree` did last; null when its folder is not there, or does not
   *  say so in time. */
  const activityOf = async (worktree: string): Promise<WorktreeActivity | null> =>
    (await usable(worktree)) === true ? activity(worktree) : null;

  /** The real path of `repo`, or `repo` when the OS cannot say. One asked for
   *  at a time, as in `usable`. */
  const resolved = (repo: string): Promise<string> => {
    const under = resolving.get(repo);
    if (under !== undefined) return under;
    const asked = realpath(repo)
      .then((real) => (real === null ? repo : getPathFromStr(real)))
      .finally(() => resolving.delete(repo));
    resolving.set(repo, asked);
    return asked;
  };

  /** `repo` as git lists it among `worktrees`: a scan may have come to it
   *  through a link. As it was found when git lists none; null while the OS
   *  does not say in time, and once it does, what is not worked out for that
   *  is. */
  const spelledByGit = async (repo: string, worktrees: WorktreeEntry[]): Promise<string | null> => {
    const isListed = (folder: string) => worktrees.some((one) => one.path === folder);
    if (worktrees.length === 0 || isListed(repo) || !scanned.repos().includes(repo)) return repo;
    const asOne = (real: string) => (isListed(real) ? real : repo);
    const late = cameLate.get(repo);
    if (late !== undefined) {
      cameLate.delete(repo);
      return asOne(late);
    }
    const asked = resolved(repo);
    const real = await answerBy(Date.now() + FOLDER_TIMEOUT_MS, asked);
    if (real !== null) return asOne(real);
    void asked.then((told) => {
      cameLate.set(repo, asOne(told));
      run("new");
    });
    return null;
  };

  /** Work out every worktree of `repos`, each worktree once though two of
   *  them have it, with when each last changed; or, not `timed`, of each only
   *  the one it is, which a scan has just found there. */
  const workOut = async (repos: string[], timed: boolean): Promise<void> => {
    const goneBefore = new Set(gone);
    const listed = await evalPromises(repos, ASKED_AT_ONCE, async (repo) => {
      const identity = await identify(repo).catch(() => null);
      const all = identity?.worktrees ?? [];
      const own = await spelledByGit(repo, all);
      const worktrees = all.filter((one) => listedWorktreeUnusable(one) === null);
      return {
        repo,
        key: identity?.key ?? null,
        main: identity?.main ?? null,
        own,
        worktrees: timed ? worktrees : worktrees.filter((one) => one.path === own)
      };
    });
    const folders = new Set(listed.flatMap(({ worktrees }) => worktrees.map((one) => one.path)));
    const activities = new Map(
      await evalPromises(
        timed ? [...folders] : [],
        ASKED_AT_ONCE,
        async (folder) => [folder, await activityOf(folder).catch(() => null)] as const
      )
    );
    const at = timed ? now() : null;
    const goneSince = [...gone].filter((folder) => !goneBefore.has(folder));
    for (const { repo, key, main, own, worktrees } of listed) {
      // Which of the worktrees it is, is not known yet.
      if (own === null && !timed) continue;
      const entries = worktrees.flatMap((one) => {
        const did = timed ? (activities.get(one.path) ?? null) : { changedAt: null, dirty: null };
        const branch = one.branch ?? abbrevCommit(one.head ?? "");
        return did === null ? [] : [{ path: one.path, branch, ...did }];
      });
      workedOut.set(repo, { at, key, main, own: own ?? repo, entries });
      // There after all; but not one gone since this began, nor one in it.
      for (const { path: folder } of entries) {
        if (goneSince.some((one) => isIn(one, folder))) gone.add(folder);
        else gone.delete(folder);
      }
    }
    const kept = new Set([...recent.list().map((repo) => repo.path), ...scanned.repos()]);
    for (const known of [workedOut, cameLate]) {
      for (const repo of known.keys()) if (!kept.has(repo)) known.delete(repo);
    }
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
      const found = asked === "new" ? repos.filter((repo) => workedOut.has(repo)) : [];
      if (found.length > 0) logger?.log(`recent changes: found: ${found.join(", ")}`);
      once = true;
      onChange();
      if (again === null) return;
      const next = again;
      again = null;
      run(next);
    });
  };

  // Every worktree there is to list, each once: the recent list's order,
  // then the scans', then git's, where nothing else orders them.
  const list = (): RecentChangeEntry[] | null => {
    if (!once) return null;
    const repos = sources();
    /** How each repository is listed, by its key: as the first of the paths
     *  it is there by. */
    const listedAs = new Map<string, { repo: string; name: string }>();
    /** Each worktree as it was worked out last, where two of the paths have
     *  it: what `findNew` found has no time yet. */
    const worktrees = new Map<string, { at: number; entry: RecentChangeEntry }>();
    for (const { folder, name } of repos) {
      const known = workedOut.get(folder);
      if (known === undefined) continue;
      const repo = name === null ? (known.main ?? folder) : folder;
      const as = listedAs.get(known.key ?? folder) ?? { repo, name: name ?? nameOf(repo) };
      listedAs.set(known.key ?? folder, as);
      const at = known.at ?? -Infinity;
      for (const entry of known.entries) {
        if (gone.has(entry.path)) continue;
        const other = worktrees.get(entry.path);
        if (other !== undefined && other.at >= at) continue;
        worktrees.set(entry.path, { at, entry: Object.assign({}, as, entry) });
      }
    }
    const entries = [...worktrees.values()].map(({ entry }) => entry).toSorted(byLastChange);
    // None yet, as far as is known: not to be said to be none.
    const more = scanned.pending() || repos.some(({ folder }) => !workedOut.has(folder));
    return entries.length === 0 && more ? null : entries;
  };

  /** `folder`, which a scan came to, as git lists it. */
  const own = (folder: string) => cameLate.get(folder) ?? workedOut.get(folder)?.own ?? folder;

  /** `folder`, which the scans found no more, listed as `at`, was looked at:
   *  whether it is `there`. With one that is not went all that was in it. */
  const lookedAtLeft = (folder: string, at: string, there: boolean) => {
    if (disposed) return;
    if (there) {
      if (gone.delete(at)) onChange();
      return;
    }
    if (scanned.repos().includes(folder)) return;
    const before = list()?.length;
    const known = [...workedOut.values()].flatMap(({ entries }) => entries.map((one) => one.path));
    for (const one of [at, ...known]) if (isIn(at, one)) gone.add(one);
    logger?.log(`recent changes: no longer found: ${folder}`);
    if (list()?.length !== before) onChange();
  };

  /** Whether each of `left` is there, the one after the other: while one does
   *  not answer, the others stay as they are. */
  const lookAtLeft = async (): Promise<void> => {
    if (lookingAtLeft || disposed) return;
    const [next] = left;
    if (next === undefined) return;
    const [folder, at] = next;
    left.delete(folder);
    const under = looking.get(at);
    if (under === undefined) {
      lookingAtLeft = true;
      const there = await look(at).catch(() => true);
      lookingAtLeft = false;
      lookedAtLeft(folder, at, there);
    } else {
      // For a page, which waits for it no longer than its limit.
      void under.catch(() => true).then((there) => lookedAtLeft(folder, at, there));
    }
    await lookAtLeft();
  };

  const findNew = () => {
    if (disposed) return;
    const found = new Set(scanned.repos());
    const before = [...foundLast].filter((folder) => !found.has(folder));
    foundLast = new Set(found);
    // Not what a scan directory taken off the list held: that is still there.
    const dirs = scanned.list().map((one) => one.path);
    for (const folder of before) {
      const holding = dirs.filter((dir) => isIn(dir, folder));
      // One that does not answer says nothing, and is not to be asked more.
      if (holding.some((dir) => !scanned.answers(dir))) foundLast.add(folder);
      else if (holding.length > 0) left.set(folder, own(folder));
    }
    let back = false;
    for (const folder of found) {
      left.delete(folder);
      if (!gone.delete(own(folder))) continue;
      back = true;
      // What went with it may be back too, which no scan says.
      for (const one of gone) if (isIn(own(folder), one)) left.set(one, one);
    }
    if (back) onChange();
    void lookAtLeft();
    run("new");
  };

  return {
    list,
    check: (anew = false) => run(anew ? "all" : "due"),
    findNew,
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
  open: (entry: RecentChangeEntry) => void,
  logger: Pick<HostLogger, "log">
): void {
  const entry = sent?.find((one) => one.path === worktree);
  if (entry !== undefined) {
    logger.log(`recent changes: opening ${worktree}`);
    open(entry);
    return;
  }
  logger.log(`recent changes: ${worktree} is not on the list, not opened`);
}
